// Sign-in for connected apps (Claude, ChatGPT and other MCP clients): OAuth 2.1 for /api/mcp.
//   GET  /.well-known/oauth-protected-resource[/api/mcp]   RFC 9728: who issues tokens for /api/mcp
//   GET  /.well-known/oauth-authorization-server           RFC 8414: the endpoints below
//   GET  /.well-known/openai-apps-challenge                OpenAI's domain check, when one is set
//   GET  /api/oauth/authorize                              checks the request, shows the consent page
//   GET  /api/oauth/resume                                 back from Google or Microsoft sign-in
//   POST /api/oauth/token | /revoke                        form posts from the app, no cookies
//   POST /api/oauth/register                               RFC 7591, capped
// All public by nature and all rate limited. Allowing an app happens in routes/v1/connectors.js with the
// person's own session. How it fits together: docs/ai/connectors.md.
import {
  OAuthError, SCOPES, authorizationServerMetadata, isOurResource, parseScopes, protectedResourceMetadata, redirectAllowed, redirectWith, validChallenge,
} from '../connectors/oauth.js';
import { describeClient } from '../connectors/clients.js';
import { connectPage, problemPage, resumePage, sendPage } from '../connectors/pages.js';
import { requestFacts } from '../services/audit.js';

const MAX_STATE = 4096;

/** Parameters of a query string or form body. Repeating one is an error (RFC 6749 3.1). */
export function oauthParams(text) {
  const out = Object.create(null);
  for (const [k, v] of new URLSearchParams(text)) {
    if (k in out) throw new OAuthError('invalid_request', `Send ${/^[a-z_]{1,40}$/.test(k) ? k : 'each parameter'} once.`);
    out[k] = v;
  }
  return out;
}

/** @param {import('fastify').FastifyInstance} app */
export default async function oauthRoutes(app, { config, clients, connectors }) {
  const limit = (name, max, timeWindow = '1 minute') => (config.rateLimit.enabled ? { max, timeWindow, keyGenerator: (req) => `oauth:${name}:${req.ip}` } : false);
  const open = (rateLimit, extra = {}) => ({ config: { auth: 'public', csrf: false, rateLimit }, schema: { hide: true }, ...extra });

  // Form posts are only understood here, not by the rest of the API.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16 * 1024 }, (req, body, done) => {
    try { done(null, oauthParams(body)); } catch (e) { done(e); }
  });

  // RFC 6749 error bodies instead of the API's own shape.
  app.setErrorHandler((err, req, reply) => {
    let status = err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    let error = err.oauth;
    let description = err.oauth ? err.message : 'The request could not be processed.';
    if (!error) {
      if (status === 401) { error = 'invalid_client'; description = 'Client authentication is not used here. Send client_id in the body.'; }
      else if (status === 429) { error = 'temporarily_unavailable'; description = 'Too many requests. Try again shortly.'; }
      else if (status >= 500) { error = 'server_error'; description = 'Something went wrong. Try again.'; req.log.error({ err }, 'oauth request failed'); }
      else { error = 'invalid_request'; status = 400; }
    }
    // Always JSON, also after a page set its own type.
    reply.code(status).header('content-type', 'application/json; charset=utf-8').header('cache-control', 'no-store').send({ error, error_description: description });
  });

  // The page may run in a popup the app watches: the API's usual opener policy would cut that link.
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method === 'GET') reply.header('cross-origin-opener-policy', 'unsafe-none');
    return payload;
  });

  // ---- discovery -------------------------------------------------------------------

  const document = (body) => async (req, reply) => {
    reply.header('cache-control', 'public, max-age=300').header('access-control-allow-origin', '*').header('cross-origin-resource-policy', 'cross-origin');
    return body;
  };
  const metadataLimit = limit('metadata', 600);
  app.get('/.well-known/oauth-protected-resource', open(metadataLimit), document(protectedResourceMetadata(config)));
  app.get('/.well-known/oauth-protected-resource/api/mcp', open(metadataLimit), document(protectedResourceMetadata(config)));
  app.get('/.well-known/oauth-authorization-server', open(metadataLimit), document(authorizationServerMetadata(config)));
  if (config.openaiAppsChallenge) {
    app.get('/.well-known/openai-apps-challenge', open(metadataLimit), async (req, reply) => {
      reply.header('content-type', 'text/plain; charset=utf-8');
      return config.openaiAppsChallenge;
    });
  }

  // ---- authorize -------------------------------------------------------------------

  app.get('/api/oauth/authorize', open(limit('authorize', 60)), async (req, reply) => {
    const problem = (title, text, status = 400) => sendPage(reply, problemPage({ title, text }), status);
    let q;
    try { q = oauthParams(req.url.split('?').slice(1).join('?')); } catch (e) { return problem("This sign-in link isn't valid", e.message); }

    // Until the app and its redirect address are known to belong together, nothing is sent back to it.
    let client;
    try { client = await clients.find(q.client_id); } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      return problem("This app can't connect", e.message, e.statusCode);
    }
    if (!q.redirect_uri || !redirectAllowed(client.redirectUris, q.redirect_uri)) {
      return problem("This sign-in link isn't valid", 'The address it would send you back to is not one the app registered. Start again from the app.');
    }
    const about = describeClient(client, q.redirect_uri);
    const state = q.state !== undefined && q.state.length <= MAX_STATE ? q.state : undefined;
    const answer = (params) => redirectWith(q.redirect_uri, { ...params, state }, config);
    // Anyone can register an app with any address, so only apps we know are redirected to without a click:
    // otherwise this route would forward visitors anywhere (RFC 9700 4.11.2).
    const refuse = (error, text) => {
      const href = answer({ error, error_description: text });
      if (about.known) return reply.redirect(href, 302);
      return sendPage(reply, problemPage({ title: "This app can't connect", text, back: { href, host: about.redirectHost } }), 400);
    };

    if (q.state !== undefined && state === undefined) return refuse('invalid_request', 'The state value is too long.');
    if (q.request !== undefined) return refuse('request_not_supported', 'Request objects are not supported.');
    if (q.request_uri !== undefined) return refuse('request_uri_not_supported', 'Request objects are not supported.');
    if (q.response_type !== 'code') return refuse('unsupported_response_type', 'Only response_type=code is supported.');
    if (q.response_mode !== undefined && q.response_mode !== 'query') return refuse('invalid_request', 'Only response_mode=query is supported.');
    if (q.code_challenge_method !== 'S256' || !validChallenge(q.code_challenge)) return refuse('invalid_request', 'PKCE with code_challenge_method=S256 is required.');
    if (!isOurResource(q.resource, config)) return refuse('invalid_target', `The resource must be ${protectedResourceMetadata(config).resource}.`);
    if (q.prompt === 'none') return refuse('interaction_required', 'A person has to allow the connection.');
    const asked = String(q.scope ?? '').split(' ').filter((s) => s && s !== 'offline_access');
    const scopes = asked.length ? parseScopes(asked.join(' ')) : [...SCOPES];
    if (!scopes.length) return refuse('invalid_scope', `Supported scopes: ${SCOPES.join(', ')}.`);

    return sendPage(reply, connectPage({
      app: about,
      scopes,
      request: connectors.sealRequest({ clientId: client.id, redirectUri: q.redirect_uri, state, codeChallenge: q.code_challenge, scopes }),
      cancel: answer({ error: 'access_denied', error_description: 'The connection was not allowed.' }),
    }));
  });

  app.get('/api/oauth/resume', open(limit('authorize', 60)), async (req, reply) => sendPage(reply, resumePage()));

  // ---- token, revoke, register ------------------------------------------------------

  /** A form body from a client that identifies itself with client_id only. */
  const form = async (req) => {
    if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers['content-type'] || '') || !req.body) throw new OAuthError('invalid_request', 'Send application/x-www-form-urlencoded.');
    const b = req.body;
    if (!b.client_id) throw new OAuthError('invalid_client', 'Send client_id.', 401);
    return b;
  };
  const known = async (b) => { if (!(await clients.exists(b.client_id))) throw new OAuthError('invalid_client', 'This app is no longer registered. Remove the connector and add it again.', 401); };

  // Claude and ChatGPT call from a few shared addresses, for everyone: the limit is per address and wide.
  app.post('/api/oauth/token', open(limit('token', 600)), async (req, reply) => {
    const b = await form(req);
    await known(b);
    if (b.resource !== undefined && !isOurResource(b.resource, config)) throw new OAuthError('invalid_target', 'These tokens are only for this MCP server.');
    reply.header('cache-control', 'no-store').header('pragma', 'no-cache');
    if (b.grant_type === 'authorization_code') {
      if (!b.code || !b.code_verifier || !b.redirect_uri) throw new OAuthError('invalid_request', 'Send code, code_verifier and redirect_uri.');
      if (b.resource === undefined) throw new OAuthError('invalid_target', 'Send resource, the address of the MCP server.');
      return connectors.exchangeCode({ code: b.code, verifier: b.code_verifier, clientId: b.client_id, redirectUri: b.redirect_uri }, requestFacts(req));
    }
    if (b.grant_type === 'refresh_token') {
      if (!b.refresh_token) throw new OAuthError('invalid_request', 'Send refresh_token.');
      return connectors.refresh({ token: b.refresh_token, clientId: b.client_id, scope: b.scope }, requestFacts(req));
    }
    throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  });

  app.post('/api/oauth/revoke', open(limit('revoke', 120)), async (req) => {
    const b = await form(req);
    if (!b.token) throw new OAuthError('invalid_request', 'Send token.');
    await connectors.revokeToken({ token: b.token, clientId: b.client_id }, requestFacts(req));
    return {};
  });

  app.post('/api/oauth/register', open(limit('register', 30, '1 hour'), { bodyLimit: 16 * 1024 }), async (req, reply) => {
    const out = await clients.register(req.body);
    reply.code(201);
    return out;
  });
}
