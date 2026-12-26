// Connected apps: consent, codes, tokens and connections (docs/ai/connectors.md).
//
// The database holds SHA-256 hashes of codes and tokens, never the values. A connection carries no rights
// of its own: every call reads the person's membership again, so removing them, changing their role,
// closing the company or changing their password takes effect on the next request.
import { randomToken, sha256 } from '../lib/crypto.js';
import { isManagerRole, permsForRole } from '../auth/permissions.js';
import { appendAudit } from '../services/audit.js';
import {
  ACCESS_PREFIX, CODE_PREFIX, OAuthError, REFRESH_PREFIX, SCOPE_WRITE, looksLikeAccessToken, looksLikeCode, looksLikeRefreshToken,
  pkceMatches, redirectHost, resourceOf,
} from './oauth.js';
import { describeClient } from './clients.js';

export const REQUEST_TTL_MS = 30 * 60_000;
export const CODE_TTL_S = 60;
export const ACCESS_TTL_S = 3600;
export const REFRESH_IDLE_DAYS = 60;
export const GRANT_MAX_DAYS = 365;
/** A refresh whose answer got lost may be sent again for this long, if its new token was never used. */
export const REFRESH_LEEWAY_S = 30;
export const MAX_GRANTS_PER_USER = 25;

// Who a connection acts for, read fresh each time. Two-step sign-in is required of owners, admins and
// HQ staff in the app (auth/sessions.js mfaState), so a connection of theirs stops without it too.
const LIVE = `
  u.status = 'active' AND m.status = 'active' AND t.status = 'active'
  AND (u.password_changed_at IS NULL OR u.password_changed_at <= g.created_at)
  AND ((m.role NOT IN ('owner', 'admin') AND u.platform_role IS NULL)
       OR EXISTS (SELECT 1 FROM mfa_factors f WHERE f.user_id = u.id AND f.confirmed_at IS NOT NULL))`;
const PEOPLE = `
  JOIN users u ON u.id = g.user_id
  JOIN memberships m ON m.user_id = g.user_id AND m.tenant_id = g.tenant_id
  JOIN tenants t ON t.id = g.tenant_id`;

const invalidGrant = (why = 'This sign-in is no longer valid. Connect again.') => new OAuthError('invalid_grant', why);

/** The principal a connection acts as: the person's own role, narrowed to the access they chose. */
export function connectorPrincipal(row) {
  const write = row.scopes.includes(SCOPE_WRITE);
  return {
    kind: 'connector',
    tenantId: row.tenant_id,
    userId: row.user_id,
    grantId: row.id,
    role: row.role,
    perms: permsForRole(row.role),
    isManager: isManagerRole(row.role),
    employeeId: row.employee_id || null,
    scopes: [write ? '*:write' : '*:read'],
    crew: false,
    person: { name: row.display_name, email: row.email, company: row.tenant_name },
    actor: { type: 'agent', id: `connector:${row.id}`, label: `${row.client_name} for ${row.display_name || row.email}` },
  };
}

/**
 * @param {{ db: import('../db.js').Db, config: import('../config.js').Config, sealer: ReturnType<typeof import('../lib/crypto.js').createSealer>,
 *           clients: ReturnType<typeof import('./clients.js').createClients>, now?: () => number }} deps
 */
export function createConnectors({ db, config, sealer, clients, now = Date.now }) {
  const resource = resourceOf(config);

  const tenantOf = async (hash) => (await db.query('SELECT connector_tenant($1) AS id', [hash])).rows[0]?.id || null;

  /** End one connection inside a tenant transaction. Its tokens stop because every use checks the connection. */
  async function endGrant(tx, id, reason, { by = null, actor, request } = {}) {
    const { rows } = await tx.query(
      `UPDATE connector_grants SET revoked_at = now(), revoked_by = $3, revoked_reason = $4
        WHERE id = $1 AND tenant_id = $2 AND revoked_at IS NULL RETURNING id, client_name, user_id`, [id, tx.tenantId, by, reason]);
    if (!rows[0]) return null;
    await appendAudit(tx, tx.tenantId, {
      actor: actor || { type: 'agent', id: `connector:${id}`, label: rows[0].client_name }, action: 'connector.disconnected', collection: 'connectors', recordId: id,
      summary: `${rows[0].client_name} disconnected`, meta: { reason, userId: rows[0].user_id }, request,
    });
    return rows[0];
  }

  /** A new access and refresh token for a connection. */
  async function issue(tx, grant) {
    const access = randomToken(ACCESS_PREFIX);
    const refresh = randomToken(REFRESH_PREFIX);
    const { rows } = await tx.query(
      `UPDATE connector_grants SET expires_at = LEAST(now() + make_interval(days => $3), created_at + make_interval(days => $4))
        WHERE id = $1 AND tenant_id = $2 RETURNING expires_at`, [grant.id, tx.tenantId, REFRESH_IDLE_DAYS, GRANT_MAX_DAYS]);
    await tx.query(
      `INSERT INTO connector_tokens (token_hash, tenant_id, grant_id, kind, expires_at)
       VALUES ($1, $3, $4, 'access', LEAST(now() + make_interval(secs => $5), $6)), ($2, $3, $4, 'refresh', $6)`,
      [sha256(access), sha256(refresh), tx.tenantId, grant.id, ACCESS_TTL_S, rows[0].expires_at]);
    return {
      refreshHash: sha256(refresh),
      body: { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: grant.scopes.join(' ') },
    };
  }

  const liveGrant = async (tx, id, lock = false) => (await tx.query(
    `SELECT g.id, g.tenant_id, g.user_id, g.client_id, g.scopes, g.resource, (${LIVE}) AS live, g.revoked_at IS NULL AND g.expires_at > now() AS open
       FROM connector_grants g ${PEOPLE} WHERE g.id = $1 AND g.tenant_id = $2 ${lock ? 'FOR UPDATE OF g' : ''}`, [id, tx.tenantId])).rows[0] || null;

  return {
    // ---- the consent screen ----------------------------------------------------------

    /** A validated sign-in request, sealed for the page to carry (nothing is stored until someone allows it). */
    sealRequest: (r) => sealer.seal('connector-request', JSON.stringify({ ...r, exp: now() + REQUEST_TTL_MS })),

    /** Open a sealed request, or null when it is not ours or too old. */
    openRequest(sealed) {
      const raw = typeof sealed === 'string' && sealed.length <= 20_000 ? sealer.open('connector-request', sealed) : null;
      if (!raw) return null;
      try { const r = JSON.parse(raw); return r.exp > now() ? r : null; } catch { return null; }
    },

    /** The companies a person can connect an app to. */
    async companies(userId) {
      const { rows } = await db.query(
        `SELECT t.id, t.name, m.role FROM memberships m JOIN tenants t ON t.id = m.tenant_id
          WHERE m.user_id = $1 AND m.status = 'active' AND t.status = 'active' ORDER BY t.name, t.id`, [userId]);
      return rows;
    },

    /**
     * The person allowed it: a one-time code for the app.
     * @param {{ userId: string, tenantId: string, request: object, scopes: string[] }} o
     */
    async approve({ userId, tenantId, request: r, scopes }) {
      const client = await clients.find(r.clientId);
      const about = describeClient(client, r.redirectUri);
      const code = randomToken(CODE_PREFIX);
      const n = await db.withTenant({ tenantId, userId }, async (tx) => {
        const open = await tx.query(
          'SELECT count(*)::int AS n FROM connector_grants WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()', [tx.tenantId, userId]);
        if (open.rows[0].n >= MAX_GRANTS_PER_USER) return open.rows[0].n;
        await tx.query(
          `INSERT INTO connector_codes (code_hash, tenant_id, user_id, client_id, client_name, redirect_uri, code_challenge, scopes, resource, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + make_interval(secs => $10))`,
          [sha256(code), tx.tenantId, userId, r.clientId, about.name, r.redirectUri, r.codeChallenge, scopes, resource, CODE_TTL_S]);
        return 0;
      });
      return n ? { full: true } : { code };
    },

    // ---- the token endpoint ------------------------------------------------------------

    /** Code for tokens. A code works once, right or wrong; using it again ends the connection it made. */
    async exchangeCode({ code, verifier, clientId, redirectUri }, request) {
      const hash = looksLikeCode(code) ? sha256(code) : null;
      const tenantId = hash && await tenantOf(hash);
      if (!tenantId) throw invalidGrant('This code is not valid.');
      const out = await db.withTenant({ tenantId }, async (tx) => {
        const { rows } = await tx.query('SELECT *, expires_at <= now() AS expired FROM connector_codes WHERE code_hash = $1 AND tenant_id = $2 FOR UPDATE', [hash, tx.tenantId]);
        const c = rows[0];
        if (!c) return null;
        if (c.used_at) {
          if (c.grant_id) await endGrant(tx, c.grant_id, 'code_replay', { request });
          return null;
        }
        await tx.query('UPDATE connector_codes SET used_at = now() WHERE code_hash = $1 AND tenant_id = $2', [hash, tx.tenantId]);
        if (c.expired || c.client_id !== clientId || c.redirect_uri !== redirectUri || c.resource !== resource || !pkceMatches(verifier, c.code_challenge)) return null;
        const made = (await tx.query(
          `INSERT INTO connector_grants (tenant_id, user_id, client_id, client_name, redirect_host, scopes, resource, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + interval '1 day') RETURNING id, scopes`,
          // Dated from the consent, so a password change between the two still counts as later.
          [tx.tenantId, c.user_id, c.client_id, c.client_name, redirectHost(c.redirect_uri), c.scopes, c.resource, c.created_at])).rows[0];
        const live = await liveGrant(tx, made.id);
        if (!live?.live) { await tx.query("UPDATE connector_grants SET revoked_at = now(), revoked_reason = 'member_removed' WHERE id = $1 AND tenant_id = $2", [made.id, tx.tenantId]); return null; }
        await tx.query('UPDATE connector_codes SET grant_id = $3 WHERE code_hash = $1 AND tenant_id = $2', [hash, tx.tenantId, made.id]);
        const { body } = await issue(tx, made);
        const person = (await tx.query('SELECT display_name, email FROM users WHERE id = $1', [c.user_id])).rows[0];
        await appendAudit(tx, tx.tenantId, {
          actor: { type: 'user', id: c.user_id, label: person?.display_name || person?.email || null }, action: 'connector.connected', collection: 'connectors', recordId: made.id,
          summary: `${c.client_name} connected (${made.scopes.includes(SCOPE_WRITE) ? 'read and write' : 'read only'})`, meta: { clientId: c.client_id.slice(0, 300), redirectHost: redirectHost(c.redirect_uri), scopes: made.scopes }, request,
        });
        return body;
      }, { write: true });
      if (!out) throw invalidGrant('This code is not valid.');
      await touchClient(clientId);
      return out;
    },

    /**
     * Refresh: the old refresh token is spent and a new pair issued. A spent token that comes back means
     * two parties hold it, so the connection ends. The one exception is a repeat within REFRESH_LEEWAY_S
     * whose replacement was never used (the answer was lost): the unused replacement is spent instead.
     */
    async refresh({ token, clientId, scope }, request) {
      const hash = looksLikeRefreshToken(token) ? sha256(token) : null;
      const tenantId = hash && await tenantOf(hash);
      if (!tenantId) throw invalidGrant();
      const out = await db.withTenant({ tenantId }, async (tx) => {
        const read = () => tx.query(
          `SELECT k.grant_id, k.used_at, k.replaced_by, k.expires_at <= now() AS expired, k.used_at > now() - make_interval(secs => $3) AS fresh,
                  EXISTS (SELECT 1 FROM connector_tokens n WHERE n.token_hash = k.replaced_by AND n.tenant_id = k.tenant_id AND n.used_at IS NULL) AS unused_next
             FROM connector_tokens k WHERE k.token_hash = $1 AND k.tenant_id = $2 AND k.kind = 'refresh'`, [hash, tx.tenantId, REFRESH_LEEWAY_S]);
        const first = (await read()).rows[0];
        // The connection row is the lock: two refreshes of one connection run one after the other.
        const grant = first && await liveGrant(tx, first.grant_id, true);
        if (!grant || grant.client_id !== clientId || grant.resource !== resource) return null;
        const k = (await read()).rows[0];
        if (!grant.open || !grant.live || k.expired) return null;
        if (k.used_at) {
          if (!(k.fresh && k.unused_next)) { await endGrant(tx, grant.id, 'token_reuse', { request }); return null; }
          await tx.query('UPDATE connector_tokens SET used_at = now() WHERE token_hash = $1 AND tenant_id = $2', [k.replaced_by, tx.tenantId]);
        }
        if (scope !== undefined) {
          // Asking for less is answered with the connection's own access; asking for more is refused.
          const more = scope.split(' ').filter((s) => s && s !== 'offline_access' && !grant.scopes.includes(s));
          if (more.length) return { tooMuch: true };
        }
        const next = await issue(tx, grant);
        await tx.query('UPDATE connector_tokens SET used_at = COALESCE(used_at, now()), replaced_by = $3 WHERE token_hash = $1 AND tenant_id = $2', [hash, tx.tenantId, next.refreshHash]);
        return { body: next.body };
      }, { write: true });
      if (!out) throw invalidGrant();
      if (out.tooMuch) throw new OAuthError('invalid_scope', 'That is more than this connection was given. Connect again to change it.');
      await touchClient(clientId);
      return out.body;
    },

    /** RFC 7009: an app gives up its connection. Unknown tokens are not an error. */
    async revokeToken({ token, clientId }, request) {
      if (!looksLikeAccessToken(token) && !looksLikeRefreshToken(token)) return;
      const hash = sha256(token);
      const tenantId = await tenantOf(hash);
      if (!tenantId) return;
      await db.withTenant({ tenantId }, async (tx) => {
        const { rows } = await tx.query(
          `SELECT g.id FROM connector_tokens k JOIN connector_grants g ON g.id = k.grant_id AND g.tenant_id = k.tenant_id
            WHERE k.token_hash = $1 AND k.tenant_id = $2 AND g.client_id = $3`, [hash, tx.tenantId, clientId]);
        if (rows[0]) await endGrant(tx, rows[0].id, 'app', { request });
      }, { write: true });
    },

    // ---- the MCP endpoint ----------------------------------------------------------------

    /** The principal behind an access token, or null. Checked against the database on every call. */
    async authenticate(token) {
      if (!looksLikeAccessToken(token)) return null;
      const hash = sha256(token);
      const tenantId = await tenantOf(hash);
      if (!tenantId) return null;
      return db.withTenant({ tenantId }, async (tx) => {
        const { rows } = await tx.query(
          `SELECT g.id, g.tenant_id, g.user_id, g.client_name, g.scopes, m.role, m.employee_id, u.display_name, u.email, t.name AS tenant_name,
                  (g.last_used_at IS NULL OR g.last_used_at < now() - interval '60 seconds') AS stale
             FROM connector_tokens k JOIN connector_grants g ON g.id = k.grant_id AND g.tenant_id = k.tenant_id ${PEOPLE}
            WHERE k.token_hash = $1 AND k.tenant_id = $2 AND k.kind = 'access' AND k.expires_at > now()
              AND g.revoked_at IS NULL AND g.expires_at > now() AND g.resource = $3 AND ${LIVE}`, [hash, tx.tenantId, resource]);
        if (!rows[0]) return null;
        if (rows[0].stale) await tx.query('UPDATE connector_grants SET last_used_at = now() WHERE id = $1 AND tenant_id = $2', [rows[0].id, tx.tenantId]);
        return connectorPrincipal(rows[0]);
      });
    },

    // ---- Connected apps in the app --------------------------------------------------------

    /** Working connections: a person's own, or everyone's for `all`. */
    async list(tx, { userId, all = false }) {
      const { rows } = await tx.query(
        `SELECT g.id, g.client_id, g.client_name, g.redirect_host, g.scopes, g.created_at, g.last_used_at, g.expires_at, g.user_id, u.display_name, u.email
           FROM connector_grants g ${PEOPLE}
          WHERE g.tenant_id = $1 AND ($3 OR g.user_id = $2) AND g.revoked_at IS NULL AND g.expires_at > now() AND ${LIVE}
          ORDER BY COALESCE(g.last_used_at, g.created_at) DESC, g.id LIMIT 500`, [tx.tenantId, userId, all]);
      return rows.map((r) => ({
        id: r.id, name: r.client_name, redirectHost: r.redirect_host, access: r.scopes.includes(SCOPE_WRITE) ? 'write' : 'read',
        connectedAt: r.created_at, lastUsedAt: r.last_used_at, expiresAt: r.expires_at, mine: r.user_id === userId, person: r.display_name || r.email,
      }));
    },

    /** Disconnect one. Returns null when there is no such connection for this person. */
    async disconnect(tx, { id, userId, all, actor, request }) {
      const { rows } = await tx.query('SELECT user_id FROM connector_grants WHERE id = $1 AND tenant_id = $2 AND revoked_at IS NULL', [id, tx.tenantId]);
      if (!rows[0] || (!all && rows[0].user_id !== userId)) return null;
      return endGrant(tx, id, 'disconnected', { by: userId, actor, request });
    },
  };

  /** A registered client in use is not cleaned up. Document clients have no row. */
  async function touchClient(id) {
    if (id.startsWith('ftc_')) await db.query("UPDATE connector_clients SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 hour')", [id]);
  }
}

/** Someone left the company or was turned off: their connections there end, even if they come back. */
export function endMemberConnections(tx, userId, by) {
  return tx.query(
    "UPDATE connector_grants SET revoked_at = now(), revoked_by = $3, revoked_reason = 'member_removed' WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL",
    [tx.tenantId, userId, by]);
}
