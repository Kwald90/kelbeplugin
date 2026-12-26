// What was bought and what it cost, for connected apps (Claude, ChatGPT) and API keys: the same
// numbers as the Parts & prices screens (electrical-app/js/lib/parts.js), worked out from filed supplier
// invoices and imported purchase lists. Read-only, and only for someone who may read bills. The in-app
// assistant does not have these: whether it may read purchasing records is still open (docs/BACKLOG.md).
import { canRead, redactForReader } from '../../auth/access.js';
import { collectionDef } from '../../collections.js';
import { ApiError, forbidden } from '../../errors.js';
import { buildParts, jobParts, jobTotals, partMatches, unitLabel } from '../../../../electrical-app/js/lib/parts.js';

const NEEDS = ['bills', 'items', 'vendors'];
export const canUseParts = (p) => NEEDS.every((c) => canRead(p, c));
/** The newest bills are plenty to answer from; the reply says so when older ones were left out. */
const MAX_BILLS = 10_000;

const name = (v) => v?.name || v?.companyName || null;
const price = (n) => (n == null ? null : Math.round(n * 10_000) / 10_000);
const today = () => new Date().toISOString().slice(0, 10);

async function load(tx, p) {
  if (!canUseParts(p)) throw forbidden('You do not have access to supplier bills.');
  const all = async (coll, { omit = '', order = 'id', limit = 50_000 } = {}) => (await tx.query(
    `SELECT id, data${omit} AS data FROM ${collectionDef(coll).table} WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY ${order} LIMIT ${limit}`, [tx.tenantId]))
    .rows.map((r) => redactForReader(p, coll, { ...r.data, id: r.id })).filter(Boolean);
  // One query at a time: they share the transaction's connection.
  const bills = await all('bills', { omit: " - 'receipt'", order: "data->>'date' DESC NULLS LAST, id", limit: MAX_BILLS });
  return { bills, items: await all('items'), vendors: await all('vendors'), history: canRead(p, 'priceHistory') ? await all('priceHistory') : [] };
}
const partial = (src) => (src.bills.length === MAX_BILLS ? { note: `Only the newest ${MAX_BILLS.toLocaleString('en-CA')} bills were looked at.` } : {});

export const PARTS_TOOLS = [
  {
    name: 'part_prices',
    title: 'What a part cost',
    description: 'What the company paid for parts, from its own supplier invoices: last price, the price before, lowest, each supplier\'s latest price, and the latest purchases. Search by part name, part number or supplier. Prices are dollars per unit, before tax; amounts are cents (CAD).',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['query'],
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 100, description: 'Words or a part number, e.g. "QO120" or "14/2 white Westburne".' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      },
    },
    async run(ctx, i) {
      return ctx.tenant(async (tx) => {
        const src = await load(tx, ctx.principal);
        const names = new Map(src.vendors.map((v) => [v.id, name(v)]));
        const who = (x) => names.get(x?.vendorId) || x?.supplier || null;
        const found = buildParts({ ...src, today: today() }).filter((p) => partMatches(p, i.query, { vendorNames: names }));
        const at = (x) => (x ? { price: price(x.price), date: x.date || null, supplier: who(x) } : null);
        return {
          count: found.length, ...partial(src),
          parts: found.slice(0, i.limit ?? 5).map((p) => ({
            name: p.name, itemId: p.itemId, partNumbers: p.partNos.slice(0, 8), unit: unitLabel(p.unit),
            last: at(p.last), previous: at(p.previous), changePct: p.changePct, lowest: price(p.low), average: price(p.average),
            timesBought: p.count, spentCents: p.spentCents, spentLast12MonthsCents: p.yearSpentCents,
            suppliers: p.suppliers.slice(0, 8).map((s) => ({ supplier: who(s), latestPrice: price(s.price), date: s.date || null, partNumber: s.partNo })),
            latestPurchases: p.purchases.slice(-8).reverse().map((x) => ({ date: x.date || null, supplier: who(x), invoice: x.number || null, qty: x.qty, unit: unitLabel(x.unit), price: price(x.dollars), amountCents: x.amountCents, jobId: x.jobId })),
          })),
        };
      });
    },
  },
  {
    name: 'job_parts',
    title: 'What a job bought',
    description: 'Everything bought for one job on supplier invoices: total cost with tax, and each part with its quantity, price and cost, biggest first. Give the job id or the job number. Amounts are cents (CAD), prices dollars per unit before tax. Labour and what the customer is charged are not in it.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['job'],
      properties: {
        job: { type: 'string', minLength: 1, maxLength: 128, description: 'A job id, or a number such as "J-1042".' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
      },
    },
    async run(ctx, i) {
      return ctx.tenant(async (tx) => {
        if (!canRead(ctx.principal, 'jobs')) throw forbidden('You do not have access to jobs.');
        const { rows } = await tx.query("SELECT id, data->>'number' AS number, data->>'title' AS title FROM jobs WHERE tenant_id = $1 AND deleted_at IS NULL AND (id = $2 OR lower(data->>'number') = lower($2)) ORDER BY (id = $2) DESC LIMIT 2", [tx.tenantId, i.job.trim()]);
        if (!rows[0]) throw new ApiError(404, 'not_found', 'No job with that id or number.');
        if (rows.length > 1 && rows[0].id !== i.job.trim()) throw new ApiError(409, 'ambiguous', 'More than one job has that number. Use the job id.');
        const job = rows[0], src = await load(tx, ctx.principal);
        const t = jobTotals(job.id, src), parts = jobParts(job.id, src);
        return {
          job, totalCents: t.totalCents, partsCents: t.materialCents, otherCents: t.otherCents, taxCents: t.taxCents, invoices: t.bills, partCount: parts.length, ...partial(src),
          parts: parts.slice(0, i.limit ?? 50).map((p) => ({ name: p.name, partNumber: p.partNo, itemId: p.itemId, qty: p.qty, unit: unitLabel(p.unit), lowPrice: price(p.low), highPrice: price(p.high), costCents: p.costCents })),
        };
      });
    },
  },
];
