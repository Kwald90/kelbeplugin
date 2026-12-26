// /api/mcp: the Model Context Protocol endpoint (Streamable HTTP, stateless, JSON
// responses). Two ways in, both as Authorization: Bearer …
//   - an access token from the sign-in flow (routes/oauth.js): a person connected Claude, ChatGPT or
//     another MCP client. Every plan. Their role decides, narrowed to the access they chose;
//   - a company API key (ft_live_… / ft_test_…), whose scopes decide the tools.
// A 401 names the sign-in documents (WWW-Authenticate), which is how clients find the flow.
// Protocol handling is in src/ai/mcp.js; docs/ai/mcp.md and docs/ai/connectors.md explain both.
import { ApiError } from '../errors.js';
import { apiKeyPrincipal } from '../auth/guard.js';
import { sha256 } from '../lib/crypto.js';
import { requestFacts } from '../services/audit.js';
import { assertFeature } from '../services/entitlements.js';
import { readAiConfig } from '../ai/config.js';
import { createMcp } from '../ai/mcp.js';
import { SCOPES, bearerChallenge, looksLikeAccessToken } from '../connectors/oauth.js';

/** Calls with no valid sign-in, per address and minute. Wide: Claude and ChatGPT each call from a few addresses. */
export const MAX_REFUSED_PER_MINUTE = 600;

/** @param {import('fastify').FastifyInstance} app */
export default async function mcpRoutes(app, { db, records, config, connectors }) {
  const aiCfg = readAiConfig();
  const mcp = createMcp({ db, records, config });
  const limit = config.rateLimit.enabled
    ? { max: (req) => (req.headers.authorization ? aiCfg.mcpPerMinute : MAX_REFUSED_PER_MINUTE), timeWindow: '1 minute', keyGenerator: (req) => `mcp:${sha256(String(req.headers.authorization || req.ip)).toString('hex').slice(0, 32)}` }
    : false;
  // The limit above is per token, so made-up tokens would each get a fresh one: refusals also count per address.
  let minute = 0;
  let refused = new Map();
  function countRefusal(ip) {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) { minute = now; refused = new Map(); }
    const n = (refused.get(ip) || 0) + 1;
    refused.set(ip, n);
    if (config.rateLimit.enabled && n > MAX_REFUSED_PER_MINUTE) throw new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.');
  }

  app.addHook('onSend', async (req, reply, payload) => {
    if (reply.statusCode === 401 && !reply.hasHeader('www-authenticate')) {
      reply.header('www-authenticate', bearerChallenge(config, req.headers.authorization ? { error: 'invalid_token', description: 'The access token is invalid or has ended' } : {}));
    }
    return payload;
  });

  async function principalFor(req) {
    const origin = req.headers.origin;
    // DNS-rebinding guard from the MCP spec: browsers may only call from our own origins.
    if (origin !== undefined && !config.corsOrigins.includes(origin)) throw new ApiError(403, 'forbidden', 'This origin may not call the MCP endpoint.');
    if (req.auth?.apiKey) return apiKeyPrincipal(req.auth.apiKey);
    const token = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''))?.[1];
    const p = looksLikeAccessToken(token) ? await connectors.authenticate(token) : null;
    if (p) return p;
    countRefusal(req.ip);
    throw new ApiError(401, 'unauthenticated', 'Sign in through your MCP client, or send a company API key: Authorization: Bearer ft_live_… (create one in Settings, API keys).');
  }

  // csrf: false: only bearer tokens get in (never cookies), so the CSRF header check has nothing
  // to protect, and a client with no token should get a clear 401 instead of csrf_failed.
  app.post('/api/mcp', { config: { auth: 'public', csrf: false, rateLimit: limit }, schema: { hide: true } }, async (req, reply) => {
    const p = await principalFor(req);
    // Every plan has `mcp` today; the key in electrical-app/js/plans.js is where a later price would apply.
    await assertFeature(db, p.tenantId, 'mcp');
    const r = await mcp.post(p, req.body, requestFacts(req), req.headers);
    reply.code(r.status);
    if (r.insufficientScope) reply.header('www-authenticate', bearerChallenge(config, { error: 'insufficient_scope', description: 'This connection is read only', scopes: SCOPES }));
    if (r.body === undefined) return reply.send();
    reply.header('content-type', 'application/json; charset=utf-8');
    return r.body;
  });

  // No server-initiated stream and no sessions: GET and DELETE are not offered (spec: 405).
  const notAllowed = async (req, reply) => {
    await principalFor(req);
    reply.code(405).header('allow', 'POST');
    return { error: { code: 'method_not_allowed', message: 'The MCP endpoint takes POST only (no SSE stream, no sessions).', requestId: req.id } };
  };
  app.get('/api/mcp', { config: { auth: 'public', csrf: false, rateLimit: limit }, schema: { hide: true } }, notAllowed);
  app.delete('/api/mcp', { config: { auth: 'public', csrf: false, rateLimit: limit }, schema: { hide: true } }, notAllowed);
}
