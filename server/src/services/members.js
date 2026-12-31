// The people of one company: add, change (role, on or off) and remove. The company's own Team screen
// (routes/v1/admin.js) and HQ (routes/hq-tenants.js) both go through here, so the same rules hold:
// a company always keeps an active owner, and whoever leaves is signed out there at once.
// Every function takes a TenantTx; the caller checks who may do it and writes the audit event.
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { EMAIL_RE, normaliseEmail } from './tenants.js';
import { issuePasswordLink } from './resets.js';
import { pointsRecordedByOthers } from './location.js';
import { endMemberConnections } from '../connectors/service.js';

export async function loadMember(tx, id) {
  const { rows } = await tx.query(
    `SELECT m.*, u.email, u.display_name, u.platform_role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.id = $1 AND m.tenant_id = $2`, [id, tx.tenantId]);
  if (!rows[0]) throw notFound('No such member.');
  return rows[0];
}

async function keepAnOwner(tx, m) {
  if (m.role !== 'owner' || m.status !== 'active') return;
  const { rows } = await tx.query("SELECT count(*)::int AS n FROM memberships WHERE tenant_id = $1 AND role = 'owner' AND status = 'active'", [tx.tenantId]);
  if (rows[0].n <= 1) throw conflict('A company needs at least one active owner.');
}

/** Linking a member to an employee record: free, and with no location points another account recorded. */
async function checkEmployee(tx, employeeId, userId, { except = null, moved = true } = {}) {
  const taken = await tx.query('SELECT 1 FROM memberships WHERE tenant_id = $1 AND employee_id = $2 AND ($3::uuid IS NULL OR id <> $3)', [tx.tenantId, employeeId, except]);
  if (taken.rows.length) throw conflict('That employee record is already linked to another member.');
  if (moved && await pointsRecordedByOthers(tx, employeeId, userId)) {
    throw conflict('That employee record holds location history recorded by another person, which only they can see. Link it again once retention has removed it.');
  }
}

/** Their sessions in this company and the AI apps they connected to it end now. */
async function signOut(tx, userId, by) {
  await tx.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL', [userId, tx.tenantId]);
  await endMemberConnections(tx, userId, by);
}

/** Add someone. A new email gets an invite to set a password; no email makes a PIN-only member. */
export async function addMember(tx, { name, email: rawEmail = null, role, employeeId = null }, { config, email, noStaff = false }) {
  const addr = rawEmail ? normaliseEmail(rawEmail) : null;
  if (addr && !EMAIL_RE.test(addr)) throw badRequest('That email address does not look right.');
  const known = addr ? (await tx.query('SELECT id, platform_role FROM users WHERE email = $1', [addr])).rows[0] : null;
  if (noStaff && known?.platform_role) throw forbidden('Fishtape staff are not added to a company from here. Use support access, or have its owner invite them.');
  const userId = known?.id || (await tx.query('INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id', [addr, name])).rows[0].id;
  const invite = Boolean(addr && !known);
  if ((await tx.query('SELECT 1 FROM memberships WHERE tenant_id = $1 AND user_id = $2', [tx.tenantId, userId])).rows.length) throw conflict('That person is already a member.');
  if (employeeId) await checkEmployee(tx, employeeId, userId);
  const { rows } = await tx.query(
    `INSERT INTO memberships (tenant_id, user_id, role, employee_id, status) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [tx.tenantId, userId, role, employeeId || null, invite ? 'invited' : 'active']);
  if (invite) await issuePasswordLink(tx, { config, email }, { userId, to: addr, invite: true });
  return loadMember(tx, rows[0].id);
}

/** Change `cur` (from loadMember). `b`: { role?, status?, employeeId? }; only the keys given change. */
export async function changeMember(tx, cur, b, by) {
  if ((b.role && b.role !== 'owner') || b.status === 'disabled') await keepAnOwner(tx, cur);
  if (b.employeeId) await checkEmployee(tx, b.employeeId, cur.user_id, { except: cur.id, moved: b.employeeId !== cur.employee_id });
  await tx.query(
    `UPDATE memberships SET role = COALESCE($3, role), employee_id = CASE WHEN $4 THEN $5 ELSE employee_id END,
            status = COALESCE($6, status), updated_at = now() WHERE id = $1 AND tenant_id = $2`,
    [cur.id, tx.tenantId, b.role ?? null, 'employeeId' in b, b.employeeId ?? null, b.status ?? null]);
  if (b.status === 'disabled') await signOut(tx, cur.user_id, by);
  return loadMember(tx, cur.id);
}

/** Take `m` (from loadMember) out of the company. Their account, and everything they made here, stays. */
export async function removeMember(tx, m, by) {
  await keepAnOwner(tx, m);
  await tx.query('DELETE FROM memberships WHERE id = $1 AND tenant_id = $2', [m.id, tx.tenantId]);
  await signOut(tx, m.user_id, by);
  return m;
}
