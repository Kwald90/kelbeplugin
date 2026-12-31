// Supplier invoices from a file, a phone scan or a watched folder (docs/office/supplier-invoices.md).
//
//   receiveInvoice   one file -> a row in the same inbox as emailed invoices (supplier_emails), read by the
//                    same worker job (services/supplier-mail.js). The type comes from the bytes. The same
//                    file twice is one row. Nothing is filed here: a person checks and files it.
//   saveReading      a person's corrections, kept as the reading to file
//   saveLayout       "this column is the price": kept for every later invoice with the same headings
//   folder keys      a key for the helper that watches a folder on an office computer. Only its SHA-256 is
//                    stored. It can add invoices to its own company and read nothing back.
import { createHash, randomBytes } from 'node:crypto';
import { ApiError, notFound } from '../errors.js';
import { invoiceFileKind } from '../email/file-kind.js';
import { XLSX } from '../email/file-kind.js';
import { MAX_PAGES } from '../email/pdf-text.js';
import { ROLE_BY_ID, headKey } from '../../../electrical-app/js/lib/invoice-table.js';
import { appendAudit } from './audit.js';
import { enqueue } from './queue.js';
import { MAX_FILE_BYTES, analyse, rereadInvoice } from './supplier-mail.js';

export { MAX_FILE_BYTES };
export const FOLDER_KEY_RE = /^ftf_[A-Za-z0-9_-]{43}$/;
export const MAX_FOLDER_KEYS = 10;
const WAITING = ['received', 'needs_job', 'unreadable', 'duplicate'];
const sha256 = (v) => createHash('sha256').update(v).digest('hex');

export const cleanName = (s) => String(s || '').replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f<>:"|?*\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

/** Why a file can't be taken, as an error a person can act on. */
function refuse(kind) {
  if (kind?.kind === 'heic') return new ApiError(415, 'heic', 'This is an iPhone HEIC photo. Use Scan in the app, or save it as a JPEG or PDF.');
  if (kind?.kind === 'oldxls') return new ApiError(415, 'old_excel', 'This is an old Excel file (.xls). Open it in Excel, save it as .xlsx, and drop it in again.');
  return new ApiError(415, 'file_type', 'Drop in a PDF, an Excel or CSV file, or a photo (JPEG or PNG).');
}

/**
 * Take in one file. Returns { row, duplicate }.
 * @param {{ db, store, ctx: { tenantId: string, userId?: string|null }, name: string, bytes: Uint8Array, source: 'upload'|'scan'|'folder',
 *           perDay: number, folderKeyId?: string|null, audit?: object|null }} o
 */
export async function receiveInvoice({ db, store, ctx, name, bytes, source, perDay, folderKeyId = null, audit = null }) {
  if (!store) throw new ApiError(503, 'files_unavailable', 'File storage is off on this server.');
  if (!bytes?.byteLength) throw new ApiError(400, 'empty_file', 'That file is empty.');
  if (bytes.byteLength > MAX_FILE_BYTES) throw new ApiError(413, 'too_large', `That file is over ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
  const file = cleanName(name) || 'invoice';
  const kind = invoiceFileKind(bytes, file);
  if (!kind || kind.kind === 'heic' || kind.kind === 'oldxls') throw refuse(kind);
  const hash = sha256(bytes);
  const same = (tx) => tx.query(`SELECT * FROM supplier_emails e WHERE tenant_id = $1 AND file_sha256 = $2 AND status <> 'dismissed'
      AND (status <> 'split' OR EXISTS (SELECT 1 FROM supplier_emails c WHERE c.tenant_id = $1 AND c.part_of = e.id AND c.status <> 'dismissed'))`, [tx.tenantId, hash]).then((r) => r.rows[0]);
  const before = await db.withTenant(ctx, async (tx) => {
    const dup = await same(tx);
    if (dup) return dup;
    const n = (await tx.query("SELECT count(*)::int AS n FROM supplier_emails WHERE tenant_id = $1 AND source <> 'email' AND part_of IS NULL AND received_at > now() - interval '1 day'", [tx.tenantId])).rows[0].n;
    if (n >= perDay) throw new ApiError(429, 'daily_cap', `That is ${perDay} invoices in a day, the most one company can add. The rest can go in tomorrow.`);
    return null;
  });
  if (before) {
    const row = source === 'folder' ? null : await db.withTenant(ctx, (tx) => againIfMissing(tx, before.id), { write: true });
    return { row: row || before, duplicate: !row };
  }
  const saved = await store.save(bytes);
  try {
    const out = await db.withTenant(ctx, async (tx) => {
      // Every invoice that was in this file has been taken off the list: the file counts as new again.
      await tx.query(`UPDATE supplier_emails e SET status = 'dismissed', updated_at = now() WHERE tenant_id = $1 AND file_sha256 = $2 AND status = 'split'
          AND NOT EXISTS (SELECT 1 FROM supplier_emails c WHERE c.tenant_id = $1 AND c.part_of = e.id AND c.status <> 'dismissed')`, [tx.tenantId, hash]);
      const r = await tx.query(
        `INSERT INTO supplier_emails (tenant_id, subject, sent_at, attachments, status, source, uploaded_by, folder_key_id, file_sha256)
         VALUES ($1, $2, NULL, $3, 'received', $4, $5, $6, $7)
         ON CONFLICT (tenant_id, file_sha256) WHERE file_sha256 IS NOT NULL AND status <> 'dismissed' DO NOTHING RETURNING *`,
        [tx.tenantId, file, JSON.stringify([{ key: saved.key, filename: file, contentType: kind.contentType, size: saved.size, sha256: saved.sha256 }]), source, ctx.userId || null, folderKeyId, hash]);
      const row = r.rows[0];
      if (!row) return { row: await same(tx), duplicate: true };
      await enqueue(tx, { kind: 'supplier_mail_import', tenantId: tx.tenantId, payload: { tenantId: tx.tenantId, id: row.id }, dedupeKey: `supplier_mail_import:${row.id}`, maxAttempts: 4 });
      if (audit) await appendAudit(tx, tx.tenantId, { ...audit, action: 'supplier_invoice.added', collection: null, recordId: row.id, summary: `Supplier invoice added from ${{ scan: 'a scan', folder: 'the invoice folder' }[source] || 'a file'}: ${file}`.slice(0, 300) });
      return { row, duplicate: false };
    }, { write: true });
    if (out.duplicate) await store.remove(saved.key).catch(() => {});
    return out;
  } catch (e) {
    await store.remove(saved.key).catch(() => {});
    throw e;
  }
}

/**
 * A file with several invoices in it, dropped in again by a person. When some of them were taken off the list, or
 * the file was longer than what was read then, it is read again: splitInvoices adds only what is missing.
 */
async function againIfMissing(tx, id) {
  const row = (await tx.query("SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 AND status = 'split' FOR UPDATE", [tx.tenantId, id])).rows[0];
  if (!row) return null;
  const off = (await tx.query("SELECT 1 FROM supplier_emails WHERE tenant_id = $1 AND part_of = $2 AND status = 'dismissed' LIMIT 1", [tx.tenantId, id])).rows.length > 0;
  const more = (row.attachments || []).some((a) => a.contentType === 'application/pdf' && (!a.pageCount || a.pagesRead < Math.min(a.pageCount, MAX_PAGES)));
  if (!off && !more) return null;
  await enqueue(tx, { kind: 'supplier_mail_import', tenantId: tx.tenantId, payload: { tenantId: tx.tenantId, id }, dedupeKey: `supplier_mail_import:${id}`, maxAttempts: 4 });
  return (await tx.query("UPDATE supplier_emails SET status = 'received', updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING *", [tx.tenantId, id])).rows[0];
}

// ---- the files people added, and taking invoices out again ---------------------------------------------

/** Where one invoice stands: `gone` is taken off the list, or filed and voided since. */
const STATE = `CASE WHEN e.status = 'filed' THEN CASE WHEN b.id IS NOT NULL THEN 'filed' ELSE 'gone' END WHEN e.status = 'dismissed' THEN 'gone' WHEN e.status = 'duplicate' THEN 'duplicate' ELSE 'waiting' END`;
const LIVE_BILL = "LEFT JOIN bills b ON b.tenant_id = e.tenant_id AND b.id = e.bill_id AND b.deleted_at IS NULL AND b.status IS DISTINCT FROM 'void'";
export const MAX_REMOVE = 500;

/** Every file that was dropped, scanned or came from a folder, newest first, with how many invoices of it stand where. */
export async function listFiles(tx, { id = null } = {}) {
  const { rows } = await tx.query(
    `SELECT p.id, p.subject, p.source, p.received_at, p.attachments->0->>'contentType' AS type, c.n, c.waiting, c.filed, c.duplicate, c.gone
       FROM supplier_emails p JOIN LATERAL (
         SELECT count(*)::int AS n, count(*) FILTER (WHERE s = 'waiting')::int AS waiting, count(*) FILTER (WHERE s = 'filed')::int AS filed,
                count(*) FILTER (WHERE s = 'duplicate')::int AS duplicate, count(*) FILTER (WHERE s = 'gone')::int AS gone
           FROM (SELECT ${STATE} AS s FROM supplier_emails e ${LIVE_BILL} WHERE e.tenant_id = $1 AND (e.part_of = p.id OR (e.id = p.id AND NOT EXISTS (SELECT 1 FROM supplier_emails k WHERE k.tenant_id = $1 AND k.part_of = p.id)))) x) c ON true
      WHERE p.tenant_id = $1 AND p.part_of IS NULL AND p.source <> 'email' AND ($2::uuid IS NULL OR p.id = $2)
        AND NOT (p.status = 'dismissed' AND EXISTS (SELECT 1 FROM supplier_emails q WHERE q.tenant_id = $1 AND q.file_sha256 = p.file_sha256 AND q.status <> 'dismissed'))
      ORDER BY p.received_at DESC LIMIT 200`, [tx.tenantId, id]);
  return rows.map((r) => ({ id: r.id, name: r.subject || 'Invoice', source: r.source, addedAt: new Date(r.received_at).toISOString(), kind: r.type === 'application/pdf' ? 'pdf' : /^image\//.test(r.type || '') ? 'photo' : 'sheet', count: r.n, waiting: r.waiting, filed: r.filed, duplicate: r.duplicate, gone: r.gone }));
}

/** The invoices of one file, each with where it stands. */
export async function fileInvoices(tx, id) {
  const [file] = await listFiles(tx, { id });
  if (!file) throw notFound('No such file.');
  const { rows } = await tx.query(
    `SELECT e.*, ${STATE} AS state, b.status AS bill_status FROM supplier_emails e ${LIVE_BILL}
      WHERE e.tenant_id = $1 AND (e.part_of = $2 OR (e.id = $2 AND e.status <> 'split')) ORDER BY e.part_no NULLS FIRST LIMIT 1000`, [tx.tenantId, id]);
  return { file, rows };
}

/** Read again by the worker, a moment from now; it shows as being read until then. */
async function readAgain(tx, ids) {
  await tx.query("UPDATE supplier_emails SET status = 'received', dedupe_key = NULL, bill_id = NULL, job_id = NULL, note = NULL, updated_at = now() WHERE tenant_id = $1 AND id = ANY($2::uuid[])", [tx.tenantId, ids]);
  for (const id of ids) await enqueue(tx, { kind: 'supplier_invoice_reread', tenantId: tx.tenantId, payload: { tenantId: tx.tenantId, id }, dedupeKey: `supplier_invoice_reread:${id}`, maxAttempts: 4 });
}

/** The copies that stood aside for invoices with these numbers are read again, so one of them takes the place. How many. */
export async function doublesBack(tx, numbers) {
  const list = [...new Set(numbers.map((n) => String(n || '').trim().toLowerCase()).filter(Boolean))];
  if (!list.length) return 0;
  const ids = (await tx.query("SELECT id FROM supplier_emails WHERE tenant_id = $1 AND status = 'duplicate' AND lower(trim(COALESCE(parsed->>'number', parsed->>'orderNumber'))) = ANY($2) LIMIT 1000", [tx.tenantId, list])).rows.map((r) => r.id);
  if (ids.length) await readAgain(tx, ids);
  return ids.length;
}

/**
 * Take invoices out: a whole file, or the ones picked. One that waits leaves the list. A filed one has its bill
 * voided, so its prices and job costs stop counting; it is left alone (and named in `kept`) when it is marked
 * paid, billed on to a customer, or in a closed month. A copy that only stood aside as a duplicate of one that
 * goes comes back on the list by itself. Nothing is erased: putBack undoes it.
 * @returns {Promise<{ removed: number, voided: number, back: number, kept: { id: string, number: string|null, reason: string }[] }>}
 */
export async function removeInvoices(tx, records, p, { ids = null, fileId = null }, who) {
  if (fileId) ids = (await fileInvoices(tx, fileId)).rows.map((r) => r.id);
  const { rows } = await tx.query(`SELECT e.id, e.status, e.parsed, e.bill_id, ${STATE} AS state, b.status AS bill_status, b.data->'lines' AS lines
      FROM supplier_emails e ${LIVE_BILL} WHERE e.tenant_id = $1 AND e.id = ANY($2::uuid[]) AND e.status <> 'split' ORDER BY e.id FOR UPDATE OF e`, [tx.tenantId, ids]);
  const kept = [], gone = [];
  let voided = 0;
  const numberOf = (r) => r.parsed?.number || r.parsed?.orderNumber || null;
  const billed = rows.some((r) => r.state === 'filed') ? new Set((await tx.query(
    "SELECT jsonb_array_elements_text(data->'tm'->'billLineIds') AS id FROM invoices WHERE tenant_id = $1 AND deleted_at IS NULL AND status IS DISTINCT FROM 'void' AND jsonb_typeof(data->'tm'->'billLineIds') = 'array'", [tx.tenantId])).rows.map((r) => r.id)) : null;
  for (const r of rows) {
    if (r.state === 'gone') continue;
    if (r.state === 'filed') {
      const keep = (reason) => kept.push({ id: r.id, number: numberOf(r), reason });
      if (r.bill_status === 'paid') { keep('It is marked paid.'); continue; }
      if ([...billed].some((x) => x === r.bill_id || x.startsWith(`${r.bill_id}#`))) { keep('It was billed to a customer.'); continue; }
      try { await tx.savepoint(() => records.patchRecord(tx, p, 'bills', r.bill_id, { status: 'void' }, {}, who)); voided++; } catch (e) { if (!(e instanceof ApiError)) throw e; keep(e.message); continue; }
    }
    gone.push(r);
  }
  const out = gone.map((r) => r.id);
  if (out.length) await tx.query("UPDATE supplier_emails SET status = 'dismissed', dedupe_key = NULL, updated_at = now() WHERE tenant_id = $1 AND id = ANY($2::uuid[])", [tx.tenantId, out]);
  const back = await doublesBack(tx, gone.filter((r) => r.state !== 'duplicate').map(numberOf));
  if (out.length) await appendAudit(tx, tx.tenantId, { ...who, action: 'supplier_invoice.removed', collection: null, recordId: fileId || out[0], summary: `${out.length} supplier invoice${out.length === 1 ? '' : 's'} removed${voided ? `, ${voided} filed bill${voided === 1 ? '' : 's'} voided` : ''}` });
  return { removed: out.length, voided, back, kept };
}

/** Undo that: every invoice of a file that was taken out goes back on the list, to check and file again. */
export async function putBack(tx, { fileId, ids = null }, who) {
  const { rows } = await fileInvoices(tx, fileId);
  const parent = (await tx.query('SELECT id, status, file_sha256 FROM supplier_emails WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tx.tenantId, fileId])).rows[0];
  const list = rows.filter((r) => r.state === 'gone' && (!ids || ids.includes(r.id))).map((r) => r.id);
  if (!list.length) return { back: 0 };
  if (parent.status === 'dismissed' && !list.includes(parent.id)) await tx.query("UPDATE supplier_emails SET status = 'split', updated_at = now() WHERE tenant_id = $1 AND id = $2", [tx.tenantId, parent.id]);
  await readAgain(tx, list);
  await appendAudit(tx, tx.tenantId, { ...who, action: 'supplier_invoice.put_back', collection: null, recordId: fileId, summary: `${list.length} supplier invoice${list.length === 1 ? '' : 's'} put back on the list` });
  return { back: list.length };
}

async function waitingRow(tx, id) {
  const row = (await tx.query('SELECT * FROM supplier_emails WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tx.tenantId, id])).rows[0];
  if (!row) throw notFound('No such invoice.');
  if (!WAITING.includes(row.status)) throw new ApiError(409, 'not_waiting', row.status === 'filed' ? 'This invoice is already filed. Change the bill instead.' : 'This invoice was taken off the list.');
  return row;
}

/** Keep a person's corrected reading. Ids in it must be this company's own records. */
export async function saveReading(tx, id, reading, { userId = null } = {}) {
  const row = await waitingRow(tx, id);
  const check = async (table, ids, what) => {
    const want = [...new Set(ids.filter(Boolean))];
    if (!want.length) return;
    const { rows } = await tx.query(`SELECT id FROM ${table} WHERE tenant_id = $1 AND id = ANY($2) AND deleted_at IS NULL`, [tx.tenantId, want]);
    if (rows.length !== want.length) throw new ApiError(422, `no_${what}`, `That ${what === 'vendor' ? 'supplier' : what} no longer exists.`);
  };
  await check('vendors', [reading.vendorId], 'vendor');
  await check('jobs', [reading.jobId, ...reading.lines.map((l) => l.jobId)], 'job');
  await check('items', reading.lines.map((l) => l.itemId), 'item');
  await rememberSupplier(tx, row, reading.vendorId, userId);
  await tx.query("UPDATE supplier_emails SET draft = $3, read_by = 'person' WHERE tenant_id = $1 AND id = $2", [tx.tenantId, id, JSON.stringify(reading)]);
  return rereadInvoice(tx, id);
}

/**
 * A supplier's spreadsheet often has every number and no name on it. Once a person says whose it is, the other
 * waiting ones and every later one with the same headings are that supplier's. Only for a sheet with enough
 * known columns to be somebody's own layout, and only where the file itself names nobody.
 */
async function rememberSupplier(tx, row, vendorId, userId) {
  const p = row.parsed || {}, l = p.layout;
  const sheet = (row.attachments || []).some((a) => a.contentType === XLSX || a.contentType === 'text/csv');
  if (!vendorId || !sheet || p.supplier || !l?.signature || l.columns.filter((c) => c.role && c.role !== 'ignore').length < 5 || row.match?.vendorId === vendorId) return;
  const columns = Object.fromEntries(l.columns.map((c) => [headKey(c.text), c.role || 'ignore']).filter(([k]) => k && k.length <= 120));
  await tx.query(
    `INSERT INTO supplier_layouts (tenant_id, signature, columns, vendor_id, updated_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, signature) DO UPDATE SET vendor_id = EXCLUDED.vendor_id, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [tx.tenantId, l.signature, JSON.stringify(columns), vendorId, userId]);
  const others = (await tx.query("SELECT id FROM supplier_emails WHERE tenant_id = $1 AND id <> $2 AND status IN ('needs_job', 'unreadable') AND draft IS NULL AND parsed->'layout'->>'signature' = $3 LIMIT 200", [tx.tenantId, row.id, l.signature])).rows;
  for (const o of others) await enqueue(tx, { kind: 'supplier_invoice_reread', tenantId: tx.tenantId, payload: { tenantId: tx.tenantId, id: o.id }, dedupeKey: `supplier_invoice_reread:${o.id}`, maxAttempts: 3 });
}

/** Throw the corrections (or the AI's reading) away and read the file as it is again. */
export async function resetReading(tx, id) {
  await waitingRow(tx, id);
  await tx.query('UPDATE supplier_emails SET draft = NULL, read_by = NULL WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id]);
  return rereadInvoice(tx, id);
}

/**
 * An invoice put back after filing keeps what a person set on it. Lines an older reader left without a part number
 * get the number and description today's reader finds, when it finds the same lines (same count, quantity and amount).
 */
export async function fillUnread(tx, row) {
  const old = row.draft?.lines;
  if (!Array.isArray(old) || !old.some((l) => !l.partNo)) return 0;
  const now = (await analyse(tx, { ...row, draft: null })).parsed.lines;
  if (now.length !== old.length || !now.every((l, i) => l.amountCents === old[i].amountCents && Number(l.qty) === Number(old[i].qty))) return 0;
  let filled = 0;
  const lines = old.map((l, i) => {
    const f = now[i];
    if (l.partNo || !f.partNo || !f.checked) return l;
    filled++;
    return { ...l, partNo: f.partNo, ...(f.mfrNo ? { mfrNo: f.mfrNo } : {}), ...(f.description ? { description: f.description } : {}), checked: true, flags: [] };
  });
  if (filled) await tx.query('UPDATE supplier_emails SET draft = $3 WHERE tenant_id = $1 AND id = $2', [tx.tenantId, row.id, JSON.stringify({ ...row.draft, lines })]);
  return filled;
}

/**
 * Remember which column is which for this heading, read this invoice again with it, and queue every other
 * waiting invoice nobody has corrected. Returns { row, others, refused? }: refused when the reader does better by itself.
 */
export async function saveLayout(tx, p, id, { signature, columns, vendorId = null }) {
  await waitingRow(tx, id);
  for (const [head, role] of Object.entries(columns)) if (!head || head.length > 120 || !(role === 'ignore' || Object.hasOwn(ROLE_BY_ID, role))) throw new ApiError(400, 'bad_column', 'One of the columns is not something this can read.');
  const roles = Object.values(columns);
  if (!roles.some((r) => r === 'partNo' || r === 'description') || !roles.some((r) => r === 'amount' || r === 'price')) throw new ApiError(422, 'columns_missing', 'Say at least which column is the part number or description, and which is the price or line total.');
  if (vendorId && !(await tx.query('SELECT 1 FROM vendors WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL', [tx.tenantId, vendorId])).rows.length) throw new ApiError(422, 'no_vendor', 'That supplier no longer exists.');
  const before = (await tx.query('SELECT columns, vendor_id, updated_by, updated_at FROM supplier_layouts WHERE tenant_id = $1 AND signature = $2', [tx.tenantId, signature])).rows[0];
  await tx.query(
    `INSERT INTO supplier_layouts (tenant_id, signature, columns, vendor_id, updated_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, signature) DO UPDATE SET columns = EXCLUDED.columns, vendor_id = COALESCE(EXCLUDED.vendor_id, supplier_layouts.vendor_id), updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [tx.tenantId, signature, JSON.stringify(columns), vendorId, p.userId || null]);
  await tx.query('UPDATE supplier_emails SET draft = NULL, read_by = NULL WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id]);
  const row = await rereadInvoice(tx, id);
  if (row?.parsed?.layout?.refused === signature) {
    // The reader does better without these columns, so they are not kept for later invoices either.
    if (before) await tx.query('UPDATE supplier_layouts SET columns = $3, vendor_id = $4, updated_by = $5, updated_at = $6 WHERE tenant_id = $1 AND signature = $2', [tx.tenantId, signature, JSON.stringify(before.columns), before.vendor_id, before.updated_by, before.updated_at]);
    else await tx.query('DELETE FROM supplier_layouts WHERE tenant_id = $1 AND signature = $2', [tx.tenantId, signature]);
    return { row, others: 0, refused: true };
  }
  const others = (await tx.query("SELECT id FROM supplier_emails WHERE tenant_id = $1 AND id <> $2 AND status IN ('needs_job', 'unreadable') AND draft IS NULL AND jsonb_array_length(tables) > 0 LIMIT 200", [tx.tenantId, id])).rows;
  for (const o of others) await enqueue(tx, { kind: 'supplier_invoice_reread', tenantId: tx.tenantId, payload: { tenantId: tx.tenantId, id: o.id }, dedupeKey: `supplier_invoice_reread:${o.id}`, maxAttempts: 3 });
  return { row, others: others.length };
}

// ---- folder keys ------------------------------------------------------------------------------------

export const keyView = (r) => ({ id: r.id, name: r.name, hint: r.hint, createdAt: new Date(r.created_at).toISOString(), lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null, files: r.files });

export async function listFolderKeys(tx) {
  return (await tx.query('SELECT * FROM supplier_folder_keys WHERE tenant_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC', [tx.tenantId])).rows.map(keyView);
}

/** A new key; the key itself is returned once and never again. */
export async function createFolderKey(tx, p, name) {
  const n = (await tx.query('SELECT count(*)::int AS n FROM supplier_folder_keys WHERE tenant_id = $1 AND revoked_at IS NULL', [tx.tenantId])).rows[0].n;
  if (n >= MAX_FOLDER_KEYS) throw new ApiError(409, 'too_many_keys', `You have ${MAX_FOLDER_KEYS} folder keys. Remove one you no longer use.`);
  const key = `ftf_${randomBytes(32).toString('base64url')}`;
  const { rows } = await tx.query('INSERT INTO supplier_folder_keys (tenant_id, name, key_hash, hint, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *', [tx.tenantId, name, sha256(key), `…${key.slice(-4)}`, p.userId || null]);
  return { ...keyView(rows[0]), key };
}

export async function revokeFolderKey(tx, id) {
  const { rows } = await tx.query('UPDATE supplier_folder_keys SET revoked_at = now() WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING *', [tx.tenantId, id]);
  if (!rows[0]) throw notFound('No such key.');
  return keyView(rows[0]);
}

/** The company a key belongs to: { id, tenantId }, or null. No company is set yet, so it goes through the resolver function. */
export async function folderKeyOwner(db, key) {
  if (!FOLDER_KEY_RE.test(String(key || ''))) return null;
  const { rows } = await db.query('SELECT id, tenant_id FROM supplier_folder_key($1)', [sha256(key)]);
  return rows[0] ? { id: rows[0].id, tenantId: rows[0].tenant_id } : null;
}

export const touchFolderKey = (tx, id, added) => tx.query('UPDATE supplier_folder_keys SET last_used_at = now(), files = files + $3 WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id, added ? 1 : 0]);
