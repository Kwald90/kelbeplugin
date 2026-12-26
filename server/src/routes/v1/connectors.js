// Connected apps, for the signed-in person (docs/ai/connectors.md):
//   POST   /api/v1/connectors/request    what the consent screen shows for a sign-in request
//   POST   /api/v1/connectors/allow      the person allows it: where to send the browser with the code
//   GET    /api/v1/connectors            connected apps (own; owners and admins see everyone's)
//   DELETE /api/v1/connectors/:id        disconnect
// Sessions only: API keys, crew PIN sign-ins and the connected apps themselves can't use these. The writes
// go through the API's CSRF guard (X-Fishtape header and Origin check), and the page can't be framed.
import { conflict, forbidden, notFound, ApiError } from '../../errors.js';
import { ADMIN_ROLES, isManagerRole, permsForRole } from '../../auth/permissions.js';
import { requestFacts } from '../../services/audit.js';
import { MAX_GRANTS_PER_USER } from '../../connectors/service.js';
import { OAuthError, redirectWith, resourceOf } from '../../connectors/oauth.js';
import { authLimit, tenantCtx, who } from '../util.js';
import { canRead, canWrite } from '../../auth/access.js';
import { COLLECTIONS } from '../../collections.js';
import { agentReadable, agentWritable } from '../../ai/mcp.js';

const sealed = { type: 'string', minLength: 1, maxLength: 20_000 };
const uuid = { type: 'string', format: 'uuid' };

/** @param {import('fastify').FastifyInstance} app */
export default async function connectorRoutes(app, { config, db, connectors }) {
  const tags = ['connectors'];
  const opened = (value) => {
    const r = connectors.openRequest(value);
    if (!r) throw new ApiError(410, 'request_expired', 'This sign-in request is too old. Start again from the app.');
    return r;
  };

  app.post('/api/v1/connectors/request', {
    config: { auth: 'user', apiKey: false, rateLimit: authLimit(config, 60) },
    schema: { tags, summary: 'The person and companies an app can be connected to', body: { type: 'object', required: ['request'], additionalProperties: false, properties: { request: sealed } } },
  }, async (req) => {
    opened(req.body.request);
    const s = req.auth.session;
    const companies = await connectors.companies(s.user_id);
    return {
      person: { name: s.display_name, email: s.email },
      current: companies.some((c) => c.id === s.tenant_id) ? s.tenant_id : companies[0]?.id || null,
      companies: companies.map((c) => {
        const p = { kind: 'connector', role: c.role, perms: permsForRole(c.role), isManager: isManagerRole(c.role), scopes: ['*:write'] };
        const can = COLLECTIONS.filter((x) => canRead(p, x) && agentReadable(p, x));
        return { id: c.id, name: c.name, role: c.role, reads: can, writes: COLLECTIONS.filter((x) => canWrite(p, x) && agentWritable(p, x)) };
      }),
    };
  });

  app.post('/api/v1/connectors/allow', {
    config: { auth: 'user', apiKey: false, rateLimit: authLimit(config, 20) },
    schema: {
      tags, summary: 'Allow an app to connect to one company as the signed-in person',
      body: { type: 'object', required: ['request', 'tenantId', 'access'], additionalProperties: false, properties: { request: sealed, tenantId: uuid, access: { type: 'string', enum: ['read', 'write'] } } },
    },
  }, async (req) => {
    const { tenantId, access } = req.body;
    const r = opened(req.body.request);
    const userId = req.auth.session.user_id;
    if (!(await connectors.companies(userId)).some((c) => c.id === tenantId)) throw forbidden('You are not an active member of this company.');
    const scopes = access === 'write' ? ['fishtape.read', 'fishtape.write'] : ['fishtape.read'];
    if (!scopes.every((s) => r.scopes.includes(s))) throw forbidden('The app did not ask for that much access.');
    let out;
    try { out = await connectors.approve({ userId, tenantId, request: r, scopes }); } catch (e) {
      if (e instanceof OAuthError) throw new ApiError(400, 'app_unavailable', e.message);
      throw e;
    }
    if (out.full) throw conflict(`You already have ${MAX_GRANTS_PER_USER} connected apps. Disconnect one first, in Connected apps.`);
    return { redirect: redirectWith(r.redirectUri, { code: out.code, state: r.state }, config) };
  });

  const person = (p) => { if (p.crew) throw forbidden('Connected apps need a full sign-in, not a crew PIN.'); return p; };

  app.get('/api/v1/connectors', {
    config: { auth: 'tenant', apiKey: false },
    schema: { tags, summary: 'Connected apps: your own, or everyone\'s for owners and admins' },
  }, async (req) => {
    const p = person(req.principal);
    const all = ADMIN_ROLES.includes(p.role);
    const data = await db.withTenant(tenantCtx(p), (tx) => connectors.list(tx, { userId: p.userId, all }));
    return { url: resourceOf(config), all, data };
  });

  app.delete('/api/v1/connectors/:id', {
    config: { auth: 'tenant', apiKey: false },
    schema: { tags, summary: 'Disconnect an app (your own, or anyone\'s for owners and admins)', params: { type: 'object', required: ['id'], properties: { id: uuid } } },
  }, async (req, reply) => {
    const p = person(req.principal);
    const done = await db.withTenant(tenantCtx(p), (tx) => connectors.disconnect(tx, {
      id: req.params.id, userId: p.userId, all: ADMIN_ROLES.includes(p.role), actor: who(req).actor, request: requestFacts(req),
    }), { write: true });
    if (!done) throw notFound('No such connected app.');
    reply.code(204);
  });
}
