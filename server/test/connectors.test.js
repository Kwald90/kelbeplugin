// Connected apps (docs/ai/connectors.md): the OAuth sign-in for /api/mcp end to end, and the attacks it
// has to stop: wrong verifier, code replay, redirect mismatch, wrong audience, another company, revoked
// connections, removed members, reused refresh tokens, no session, floods. Then the official MCP SDK
// client doing the whole flow over real HTTP.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { sha256 } from '../src/lib/crypto.js';
import { HANDLERS } from '../src/services/queue.js';
import { skip, createTestDatabase } from './support/db.js';
import { ORIGIN, addMember, apiKey, call, ownerTenant, startApp } from './support/app.js';

const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata';
const CHATGPT = 'https://chatgpt.com/oauth/client.json';
const OTHER = 'https://other-app.example/oauth/client.json';
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';
const RESOURCE = `${ORIGIN}/api/mcp`;

// The three real documents as published in December 2026, and an app nobody knows.
const DOCS = {
  [CLAUDE]: { client_id: CLAUDE, client_name: 'Claude', redirect_uris: [CLAUDE_CB], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
  [CLAUDE_CODE]: { client_id: CLAUDE_CODE, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' },
  [CHATGPT]: { client_id: CHATGPT, client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'], token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] },
  [OTHER]: { client_id: OTHER, client_name: 'Claude', redirect_uris: ['https://other-app.example/cb'] },
};
const fetchClientDocument = async (url) => {
  if (!DOCS[url]) throw new Error('answered 404');
  return { text: JSON.stringify(DOCS[url]), cacheControl: 'max-age=300' };
};

let t, app, A, B, office, worker;
let rpcId = 0;

const pkce = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
const form = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined)).toString();
const unescapeHtml = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function authorize(params, on = app) {
  return on.inject({ method: 'GET', url: `/api/oauth/authorize?${form({ response_type: 'code', client_id: CLAUDE, redirect_uri: CLAUDE_CB, code_challenge_method: 'S256', resource: RESOURCE, state: 'st-1', ...params })}` });
}
const pageData = (res) => JSON.parse(unescapeHtml(/<meta name="ft-connect" content="([^"]*)">/.exec(res.body)[1]));
async function post(path, body, { headers = {}, on = app } = {}) {
  const res = await on.inject({ method: 'POST', url: `/api/oauth/${path}`, headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, payload: typeof body === 'string' ? body : form(body) });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}
const allow = (token, request, tenantId, access = 'read', on = app) => call(on, { method: 'POST', url: '/api/v1/connectors/allow', token, body: { request, tenantId, access } });

/** The person's half: authorize, allow, and the code that comes back. */
async function getCode(who, { access = 'read', params = {}, tenantId = who.tenantId } = {}) {
  const { verifier, challenge } = pkce();
  const page = await authorize({ code_challenge: challenge, scope: 'fishtape.read fishtape.write', ...params });
  assert.equal(page.statusCode, 200, page.body);
  const r = await allow(who.token, pageData(page).request, tenantId, access);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const url = new URL(r.body.redirect);
  return { code: url.searchParams.get('code'), verifier, url };
}
const exchange = ({ code, verifier }, extra = {}) => post('token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: CLAUDE, redirect_uri: CLAUDE_CB, resource: RESOURCE, ...extra });
const refresh = (token, extra = {}) => post('token', { grant_type: 'refresh_token', refresh_token: token, client_id: CLAUDE, resource: RESOURCE, ...extra });
async function connect(who, access = 'read') {
  const r = await exchange(await getCode(who, { access }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
async function rpc(token, method, params, headers = {}, on = app) {
  const res = await on.inject({
    method: 'POST', url: '/api/mcp',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    payload: { jsonrpc: '2.0', id: ++rpcId, method, ...(params ? { params } : {}) },
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}
const tool = (token, name, args) => rpc(token, 'tools/call', { name, arguments: args });
const toolNames = async (token) => (await rpc(token, 'tools/list')).body.result.tools.map((x) => x.name);

before(async () => {
  if (skip) return;
  t = await createTestDatabase('connectors');
  ({ app } = await startApp(t, { fetchClientDocument }));
  A = await ownerTenant(t, app, 'Alpha Electric');
  B = await ownerTenant(t, app, 'Bravo Electric');
  office = { ...(await addMember(t, app, A.tenantId, { role: 'office' })), tenantId: A.tenantId };
  await call(app, { method: 'POST', url: '/api/v1/employees', token: A.token, body: { id: 'emp-1', name: 'Sam Field', rateCents: 4200 } });
  worker = { ...(await addMember(t, app, A.tenantId, { role: 'electrician', employeeId: 'emp-1' })), tenantId: A.tenantId };
  await call(app, { method: 'POST', url: '/api/v1/jobs', token: A.token, body: { id: 'job-a', number: 'J-1', title: 'Alpha panel swap' } });
  await call(app, { method: 'POST', url: '/api/v1/jobs', token: B.token, body: { id: 'job-b', number: 'J-9', title: 'Bravo secret job' } });
  await call(app, { method: 'POST', url: '/api/v1/items', token: A.token, body: { id: 'item-a', sku: 'GFCI', name: 'GFCI receptacle', priceCents: 6500, costCents: 3100 } });
});
after(async () => { await app?.close(); await t?.close(); });

describe('discovery', { skip }, () => {
  test('a call with no token gets a 401 that points at the metadata; the documents agree', async () => {
    const r = await rpc(null, 'initialize', {});
    assert.equal(r.status, 401);
    const h = r.headers['www-authenticate'];
    assert.match(h, /^Bearer /);
    assert.ok(!/error=/.test(h), 'no error code when no token was sent');
    assert.match(h, /scope="fishtape\.read fishtape\.write"/);
    const metaUrl = /resource_metadata="([^"]+)"/.exec(h)[1];
    assert.equal(metaUrl, `${ORIGIN}/.well-known/oauth-protected-resource/api/mcp`);
    for (const path of ['/.well-known/oauth-protected-resource/api/mcp', '/.well-known/oauth-protected-resource']) {
      const m = await call(app, { url: path });
      assert.equal(m.status, 200);
      assert.equal(m.body.resource, RESOURCE);
      assert.deepEqual(m.body.authorization_servers, [ORIGIN]);
    }
    const as = await call(app, { url: '/.well-known/oauth-authorization-server' });
    assert.equal(as.body.issuer, ORIGIN);
    assert.deepEqual(as.body.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(as.body.token_endpoint_auth_methods_supported, ['none']);
    assert.equal(as.body.client_id_metadata_document_supported, true);
    assert.equal(as.body.authorization_response_iss_parameter_supported, true);
    assert.ok(!as.body.scopes_supported.includes('offline_access'));
  });

  test('bad tokens and bad API keys get a 401 with invalid_token', async () => {
    for (const token of ['nonsense', `fto_at_${'x'.repeat(43)}`, `ft_test_${'x'.repeat(43)}`, A.token]) {
      const r = await rpc(token, 'tools/list');
      assert.equal(r.status, 401);
      assert.match(r.headers['www-authenticate'], /error="invalid_token".*resource_metadata=/);
    }
  });

  test('the OpenAI domain check answers only when it is set', async () => {
    assert.equal((await app.inject('/.well-known/openai-apps-challenge')).statusCode, 404);
    const { app: set } = await startApp(t, { env: { OPENAI_APPS_CHALLENGE: 'abc-123' } });
    const r = await set.inject('/.well-known/openai-apps-challenge');
    assert.equal(r.statusCode, 200);
    assert.equal(r.body, 'abc-123');
    assert.match(r.headers['content-type'], /^text\/plain/);
    await set.close();
  });

  test('HQ-only servers have none of it', async () => {
    const { app: hq } = await startApp(t, { env: { FISHTAPE_API_MODE: 'hq' } });
    for (const url of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server', '/api/oauth/authorize', '/api/v1/connectors']) assert.equal((await hq.inject(url)).statusCode, 404, url);
    await hq.close();
  });
});

describe('the authorize page', { skip }, () => {
  test('is a page that cannot be framed, scripted from elsewhere or cached, and keeps its popup opener', async () => {
    const r = await authorize({ code_challenge: pkce().challenge });
    assert.equal(r.statusCode, 200);
    assert.match(r.headers['content-type'], /^text\/html/);
    assert.match(r.headers['content-security-policy'], /default-src 'none'.*script-src 'self'.*frame-ancestors 'none'/);
    assert.ok(!/unsafe-inline|\*/.test(r.headers['content-security-policy']));
    assert.equal(r.headers['x-frame-options'], 'DENY');
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.equal(r.headers['cross-origin-opener-policy'], 'unsafe-none');
    assert.ok(!/<script(?![^>]*src=)/.test(r.body), 'no inline script');
    const d = pageData(r);
    assert.deepEqual(d.app, { name: 'Claude', claimedName: 'Claude', redirectHost: 'claude.ai', local: false, documentHost: 'claude.ai', known: true });
    assert.deepEqual(d.scopes, ['fishtape.read', 'fishtape.write'], 'no scope asked for: both offered');
    const cancel = new URL(d.cancel);
    assert.equal(cancel.searchParams.get('error'), 'access_denied');
    assert.equal(cancel.searchParams.get('iss'), ORIGIN);
    assert.equal(cancel.searchParams.get('state'), 'st-1');
  });

  test('an unknown app or a redirect address it did not register gets a page, never a redirect', async () => {
    const bad = [
      { client_id: 'nobody' }, { client_id: 'https://missing.example/client.json' }, { client_id: 'https://127.0.0.1/client.json' }, { client_id: undefined },
      { redirect_uri: 'https://evil.example/cb' }, { redirect_uri: `${CLAUDE_CB}/` }, { redirect_uri: `${CLAUDE_CB}?x=1` }, { redirect_uri: 'http://claude.ai/api/mcp/auth_callback' },
      { redirect_uri: 'https://claude.ai.evil.example/api/mcp/auth_callback' }, { redirect_uri: 'https://claude.ai@evil.example/api/mcp/auth_callback' }, { redirect_uri: undefined }, { redirect_uri: 'javascript:alert(1)' },
    ];
    for (const p of bad) {
      const r = await authorize({ code_challenge: pkce().challenge, ...p });
      assert.equal(r.statusCode, 400, JSON.stringify(p));
      assert.equal(r.headers.location, undefined);
      assert.match(r.headers['content-type'], /^text\/html/);
      assert.ok(!r.body.includes('evil.example'), 'the bad address is not repeated');
    }
    const twice = await app.inject(`/api/oauth/authorize?client_id=${encodeURIComponent(CLAUDE)}&client_id=x`);
    assert.equal(twice.statusCode, 400);
  });

  test('other mistakes go back to a known app with error, state and iss', async () => {
    const ok = { code_challenge: pkce().challenge };
    const cases = [
      [{ ...ok, response_type: 'token' }, 'unsupported_response_type'], [{}, 'invalid_request'], [{ ...ok, code_challenge_method: 'plain' }, 'invalid_request'],
      [{ ...ok, code_challenge: 'short' }, 'invalid_request'], [{ ...ok, resource: undefined }, 'invalid_target'], [{ ...ok, resource: 'https://other.example/mcp' }, 'invalid_target'],
      [{ ...ok, resource: `${RESOURCE}#x` }, 'invalid_target'], [{ ...ok, scope: 'admin' }, 'invalid_scope'], [{ ...ok, prompt: 'none' }, 'interaction_required'],
    ];
    for (const [p, error] of cases) {
      const r = await authorize(p);
      assert.equal(r.statusCode, 302, JSON.stringify(p));
      const u = new URL(r.headers.location);
      assert.equal(u.origin + u.pathname, CLAUDE_CB);
      assert.equal(u.searchParams.get('error'), error);
      assert.equal(u.searchParams.get('state'), 'st-1');
      assert.equal(u.searchParams.get('iss'), ORIGIN);
    }
    // Same address in another case is the same resource.
    assert.equal((await authorize({ ...ok, resource: RESOURCE.replace('https://app.fishtape.test', 'HTTPS://APP.fishtape.test') })).statusCode, 200);
  });

  test('an app we do not know is never redirected to without a click, and its claimed name is marked', async () => {
    const r = await authorize({ client_id: OTHER, redirect_uri: 'https://other-app.example/cb', response_type: 'token' });
    assert.equal(r.statusCode, 400);
    assert.equal(r.headers.location, undefined);
    assert.match(r.body, /Go back to other-app\.example/);
    const page = pageData(await authorize({ client_id: OTHER, redirect_uri: 'https://other-app.example/cb', code_challenge: pkce().challenge }));
    assert.equal(page.app.known, false);
    assert.equal(page.app.redirectHost, 'other-app.example');
  });

  test('ChatGPT and Claude Code are recognised; loopback ignores the port and nothing else', async () => {
    const ok = { code_challenge: pkce().challenge };
    const gpt = pageData(await authorize({ ...ok, client_id: CHATGPT, redirect_uri: DOCS[CHATGPT].redirect_uris[0] }));
    assert.equal(gpt.app.name, 'ChatGPT');
    assert.equal(gpt.app.known, true);
    const code = pageData(await authorize({ ...ok, client_id: CLAUDE_CODE, redirect_uri: 'http://localhost:53211/callback' }));
    assert.equal(code.app.name, 'Claude Code');
    assert.equal(code.app.local, true);
    for (const redirect_uri of ['http://localhost:53211/other', 'http://[::1]:5/callback', 'https://localhost:53211/callback', 'http://localhost.evil.example/callback']) {
      assert.equal((await authorize({ ...ok, client_id: CLAUDE_CODE, redirect_uri })).statusCode, 400, redirect_uri);
    }
  });
});

describe('allowing', { skip }, () => {
  test('needs a real session: not signed in, two-step waiting, API key, crew, wrong origin and no CSRF header are refused', async () => {
    const request = pageData(await authorize({ code_challenge: pkce().challenge })).request;
    const body = { request, tenantId: A.tenantId, access: 'read' };
    const url = '/api/v1/connectors/allow';
    assert.equal((await call(app, { method: 'POST', url, body })).status, 401);
    const half = await call(app, { method: 'POST', url: '/api/v1/auth/login', body: { email: A.email, password: A.password, mode: 'bearer' } });
    assert.equal((await call(app, { method: 'POST', url, token: half.body.token, body })).body.error.code, 'mfa_required');
    const key = await apiKey(app, A.token, ['*:write']);
    assert.ok([401, 403].includes((await call(app, { method: 'POST', url, token: key, body })).status));
    const { access_token: conn } = await connect(office, 'write');
    for (const [method, u] of [['POST', url], ['GET', '/api/v1/connectors'], ['GET', '/api/v1/jobs'], ['GET', '/api/v1/me']]) {
      assert.equal((await call(app, { method, url: u, token: conn, ...(method === 'POST' ? { body } : {}) })).status, 401, `a connector token opens ${u}`);
    }
    assert.equal((await call(app, { method: 'POST', url, cookie: office.token, body, csrf: false })).body.error.code, 'csrf_failed');
    assert.equal((await call(app, { method: 'POST', url, cookie: office.token, body, headers: { origin: 'https://evil.example' } })).body.error.code, 'csrf_failed');
    assert.equal((await call(app, { method: 'POST', url, cookie: office.token, body, headers: { origin: ORIGIN } })).status, 200);
  });

  test('only for a company the person belongs to, and only what the app asked for', async () => {
    const page = pageData(await authorize({ code_challenge: pkce().challenge, scope: 'fishtape.read' }));
    assert.equal((await allow(office.token, page.request, B.tenantId)).status, 403);
    assert.equal((await allow(office.token, page.request, A.tenantId, 'write')).status, 403);
    assert.equal((await allow(office.token, `${page.request.slice(0, -4)}AAAA`, A.tenantId)).status, 410, 'a changed request is refused');
    const info = await call(app, { method: 'POST', url: '/api/v1/connectors/request', token: office.token, body: { request: page.request } });
    assert.equal(info.body.person.email, office.email);
    assert.deepEqual(info.body.companies.map((c) => c.name), ['Alpha Electric']);
    assert.ok(info.body.companies[0].reads.includes('jobs') && !info.body.companies[0].writes.includes('payments'));
  });

  test('sends the browser back with code, state and iss; only hashes are stored', async () => {
    const c = await getCode(office, { access: 'write' });
    assert.equal(c.url.origin + c.url.pathname, CLAUDE_CB);
    assert.equal(c.url.searchParams.get('state'), 'st-1');
    assert.equal(c.url.searchParams.get('iss'), ORIGIN);
    const r = await exchange(c);
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.body.token_type, 'Bearer');
    assert.equal(r.body.expires_in, 3600);
    assert.equal(r.body.scope, 'fishtape.read fishtape.write');
    for (const table of ['connector_codes', 'connector_tokens', 'connector_grants', 'audit_events']) {
      const { rows } = await t.superPool.query(`SELECT row_to_json(x)::text AS j FROM ${table} x`);
      for (const secret of [c.code, r.body.access_token, r.body.refresh_token]) assert.ok(!rows.some((x) => x.j.includes(secret) || x.j.includes(secret.slice(7))), `${table} holds a secret`);
    }
    const { rows } = await t.superPool.query('SELECT kind FROM connector_tokens WHERE token_hash = $1', [sha256(r.body.access_token)]);
    assert.equal(rows[0].kind, 'access');
  });
});

describe('the token endpoint', { skip }, () => {
  test('a wrong verifier, redirect, client or resource fails, and the code is spent', async () => {
    for (const [extra, status, error] of [
      [{ code_verifier: pkce().verifier }, 400, 'invalid_grant'], [{ redirect_uri: 'https://claude.ai/other' }, 400, 'invalid_grant'],
      [{ client_id: CHATGPT }, 400, 'invalid_grant'], [{ code_verifier: 'short' }, 400, 'invalid_grant'],
    ]) {
      const c = await getCode(office);
      const r = await exchange(c, extra);
      assert.equal(r.status, status);
      assert.equal(r.body.error, error, JSON.stringify(extra));
      assert.equal((await exchange(c)).body.error, 'invalid_grant', 'the right request afterwards fails too');
    }
    const c = await getCode(office);
    assert.equal((await exchange(c, { resource: 'https://other.example/mcp' })).body.error, 'invalid_target');
    assert.equal((await exchange(c, { resource: undefined })).body.error, 'invalid_target');
    assert.equal((await exchange(c, { code_verifier: undefined })).body.error, 'invalid_request');
  });

  test('a replayed code ends the connection it made', async () => {
    const c = await getCode(office);
    const first = (await exchange(c)).body;
    assert.equal((await rpc(first.access_token, 'ping')).status, 200);
    assert.equal((await exchange(c)).body.error, 'invalid_grant');
    assert.equal((await rpc(first.access_token, 'ping')).status, 401);
    assert.equal((await refresh(first.refresh_token)).body.error, 'invalid_grant');
  });

  test('two exchanges of one code at the same moment make one connection at most', async () => {
    const c = await getCode(office);
    const both = await Promise.all([exchange(c), exchange(c)]);
    assert.equal(both.filter((r) => r.status === 200).length, 1);
  });

  test('a code expires after a minute', async () => {
    const c = await getCode(office);
    await t.superPool.query("UPDATE connector_codes SET expires_at = now() - interval '1 second' WHERE code_hash = $1", [sha256(c.code)]);
    assert.equal((await exchange(c)).body.error, 'invalid_grant');
  });

  test('refresh rotates; using the old one again later ends the connection', async () => {
    const a = await connect(office, 'write');
    const b = (await refresh(a.refresh_token)).body;
    assert.notEqual(b.refresh_token, a.refresh_token);
    assert.equal(b.scope, 'fishtape.read fishtape.write');
    assert.equal((await rpc(b.access_token, 'ping')).status, 200);
    const c = (await refresh(b.refresh_token)).body;
    // a's replacement has been used, so a coming back means someone else holds it.
    assert.equal((await refresh(a.refresh_token)).body.error, 'invalid_grant');
    for (const x of [a, b, c]) assert.equal((await rpc(x.access_token, 'ping')).status, 401);
    assert.equal((await refresh(c.refresh_token)).body.error, 'invalid_grant');
    const ev = await t.superPool.query("SELECT meta FROM audit_events WHERE tenant_id = $1 AND action = 'connector.disconnected' ORDER BY seq DESC LIMIT 1", [A.tenantId]);
    assert.equal(ev.rows[0].meta.reason, 'token_reuse');
  });

  test('a refresh whose answer got lost can be repeated for 30 seconds, not later, and leaves one working token', async () => {
    const a = await connect(office);
    const lost = (await refresh(a.refresh_token)).body;
    const again = await refresh(a.refresh_token);
    assert.equal(again.status, 200);
    assert.equal((await rpc(again.body.access_token, 'ping')).status, 200);
    assert.equal((await refresh(lost.refresh_token)).body.error, 'invalid_grant', 'the lost one turning up is reuse');
    assert.equal((await rpc(again.body.access_token, 'ping')).status, 401);
    const b = await connect(office);
    await refresh(b.refresh_token);
    await t.superPool.query("UPDATE connector_tokens SET used_at = now() - interval '31 seconds' WHERE token_hash = $1", [sha256(b.refresh_token)]);
    assert.equal((await refresh(b.refresh_token)).body.error, 'invalid_grant');
  });

  test('refresh is bound to the app, cannot widen access, and access tokens end', async () => {
    const a = await connect(office);
    assert.equal((await refresh(a.refresh_token, { client_id: CHATGPT })).body.error, 'invalid_grant');
    assert.equal((await refresh(a.refresh_token, { resource: 'https://other.example/' })).body.error, 'invalid_target');
    assert.equal((await refresh(a.refresh_token, { scope: 'fishtape.write' })).body.error, 'invalid_scope');
    assert.equal((await refresh(a.access_token)).body.error, 'invalid_grant', 'an access token is not a refresh token');
    assert.equal((await rpc(a.refresh_token, 'ping')).status, 401, 'a refresh token is not an access token');
    await t.superPool.query('UPDATE connector_tokens SET expires_at = now() WHERE token_hash = $1', [sha256(a.access_token)]);
    assert.equal((await rpc(a.access_token, 'ping')).status, 401);
    assert.equal((await refresh(a.refresh_token)).status, 200, 'the connection itself goes on');
  });

  test('takes form posts only, one of each parameter, and answers in OAuth errors', async () => {
    const json = await app.inject({ method: 'POST', url: '/api/oauth/token', payload: { grant_type: 'refresh_token' } });
    assert.equal(json.statusCode, 400);
    assert.equal(json.json().error, 'invalid_request');
    assert.equal((await post('token', `client_id=${encodeURIComponent(CLAUDE)}&grant_type=refresh_token&grant_type=x`)).body.error, 'invalid_request');
    assert.equal((await post('token', { client_id: CLAUDE, grant_type: 'password' })).body.error, 'unsupported_grant_type');
    assert.equal((await post('token', { grant_type: 'refresh_token' })).body.error, 'invalid_client');
    const basic = await post('token', { client_id: CLAUDE, grant_type: 'refresh_token' }, { headers: { authorization: 'Basic eDp5' } });
    assert.equal(basic.status, 401);
    assert.equal(basic.body.error, 'invalid_client');
    // Forms are understood by the OAuth routes only.
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-fishtape': '1', 'content-type': 'application/x-www-form-urlencoded' }, payload: 'email=a' })).statusCode, 415);
  });

  test('tokens made for another address of Fishtape do not work here', async () => {
    const a = await connect(office);
    await t.superPool.query("UPDATE connector_grants SET resource = 'https://staging.fishtape.test/api/mcp' WHERE id = (SELECT grant_id FROM connector_tokens WHERE token_hash = $1)", [sha256(a.access_token)]);
    assert.equal((await rpc(a.access_token, 'ping')).status, 401);
    assert.equal((await refresh(a.refresh_token)).body.error, 'invalid_grant');
  });
});

describe('what a connection can do', { skip }, () => {
  test('read only: no write tools; asking anyway says which access is missing', async () => {
    const { access_token: ro } = await connect(office, 'read');
    const names = await toolNames(ro);
    assert.ok(names.includes('list_records') && names.includes('get_profile'));
    assert.ok(!names.some((n) => ['create_record', 'update_record', 'draft_estimate'].includes(n)));
    const r = await tool(ro, 'create_record', { collection: 'clients', record: { name: 'X' } });
    assert.equal(r.status, 403);
    assert.match(r.headers['www-authenticate'], /error="insufficient_scope".*scope="fishtape\.read fishtape\.write"/);
    assert.equal((await rpc(ro, 'tools/call', { name: 'no_such_tool' })).status, 200);
  });

  test('read and write: the person\'s role is the ceiling, and the agent rules still apply', async () => {
    const { access_token: w } = await connect(office, 'write');
    const made = await tool(w, 'create_record', { collection: 'clients', record: { name: 'Maple Homes' } });
    assert.equal(made.body.result.isError, undefined, JSON.stringify(made.body));
    const id = made.body.result.structuredContent.record.id;
    const ev = await t.superPool.query("SELECT actor_type, actor_id, actor_label FROM audit_events WHERE tenant_id = $1 AND action = 'record.create' AND record_id = $2", [A.tenantId, id]);
    assert.equal(ev.rows[0].actor_type, 'agent');
    assert.match(ev.rows[0].actor_label, /^Claude for office/);
    const inv = (await tool(w, 'create_record', { collection: 'invoices', record: { number: 'INV-C', status: 'sent', lines: [] } })).body.result;
    assert.equal(inv.isError, true);
    const tools = (await rpc(w, 'tools/list')).body.result.tools;
    const writable = tools.find((x) => x.name === 'create_record').inputSchema.properties.collection.enum;
    for (const c of ['payments', 'settings', 'signatures', 'flhas', 'locationConsents', 'rules', 'payrollRuns', 'sequences', 'enrolments']) assert.ok(!writable.includes(c), c);
    assert.ok(!tools.some((x) => /delete|pay|send/.test(x.name)));
    assert.equal((await tool(w, 'create_record', { collection: 'payments', record: { amountCents: 1 } })).body.result.isError, true);
  });

  test('nothing a connection writes sends a customer anything', async () => {
    const put = (path, body) => call(app, { method: 'PUT', url: path, token: A.token, body });
    const key = await put('/api/v1/integrations/resend', { secrets: { 'resend.api_key': 're_madeupmadeupmadeup', 'resend.from': 'Alpha <office@alpha.test>' } });
    assert.equal(key.status, 200, JSON.stringify(key.body));
    const data = { company: { name: 'Alpha Electric' }, notifications: { eta: { on: true, message: '' }, review: { on: true, url: 'https://reviews.example/a', message: '' } } };
    const cur = (await call(app, { url: '/api/v1/settings/settings', token: A.token })).body;
    const push = await call(app, { method: 'POST', url: '/api/v1/sync/push', token: A.token, body: { mutations: [{ mid: 'm-comms', baseVersion: cur?.version ?? null, collection: 'settings', id: 'settings', op: 'upsert', data }] } });
    assert.equal(push.body.results[0].status, 'ok', JSON.stringify(push.body));
    const queued = async () => (await t.superPool.query("SELECT id FROM outbox WHERE tenant_id = $1 AND data->>'status' = 'queued' ORDER BY id", [A.tenantId])).rows.map((r) => r.id);
    const make = (coll, body) => call(app, { method: 'POST', url: `/api/v1/${coll}`, token: A.token, body });
    assert.equal((await make('clients', { id: 'cl-mail', name: 'Dana Home', email: 'dana@home.test' })).status, 201);
    for (const id of ['job-app', 'job-person']) assert.equal((await make('jobs', { id, title: 'Rewire', clientId: 'cl-mail', status: 'active' })).status, 201);
    const { access_token: w } = await connect(A, 'write');
    const ok = async (name, args) => { const r = (await tool(w, name, args)).body.result; assert.equal(r.isError, undefined, JSON.stringify(r)); };
    await ok('update_record', { collection: 'jobs', id: 'job-app', patch: { status: 'complete' } });
    await ok('create_record', { collection: 'timeEntries', record: { employeeId: 'emp-1', jobId: 'job-app', kind: 'travel', clockIn: '2026-11-09T14:00:00.000Z', clockOut: null, breakMins: 0 } });
    for (const status of ['refused', 'signed']) {
      const r = (await tool(w, 'create_record', { collection: 'fieldTickets', record: { jobId: 'job-app', date: '2026-11-09', status } })).body.result;
      assert.match(r.content[0].text, /only keep fieldTickets in draft/);
    }
    assert.deepEqual(await queued(), []);
    // The same change by a person does ask for the review, so the check above means something.
    const rec = (await call(app, { url: '/api/v1/jobs/job-person', token: A.token })).body;
    const p = await call(app, { method: 'PATCH', url: '/api/v1/jobs/job-person', token: A.token, body: { status: 'complete' }, headers: { 'if-match': `"${rec.version}"` } });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.deepEqual(await queued(), ['review-job-person']);
  });

  test('a worker\'s connection sees what the worker sees: no prices, no wages', async () => {
    const { access_token: w } = await connect(worker, 'write');
    const read = (c, id) => tool(w, 'get_record', { collection: c, id });
    const item = (await read('items', 'item-a')).body.result;
    assert.equal(item.structuredContent.record.sku, 'GFCI');
    assert.equal(item.structuredContent.record.priceCents, undefined);
    assert.equal(item.structuredContent.record.costCents, undefined);
    const emp = (await read('employees', 'emp-1')).body.result;
    assert.equal(emp.structuredContent.record.name, 'Sam Field');
    assert.equal(emp.structuredContent.record.rateCents, undefined);
    assert.equal((await tool(w, 'list_records', { collection: 'invoices' })).body.result.isError, true);
    assert.equal((await tool(w, 'create_record', { collection: 'estimates', record: { title: 'x' } })).body.result?.isError ?? true, true);
  });

  test('one company only: another company\'s records do not exist', async () => {
    const { access_token: a } = await connect(A, 'write');
    assert.match((await tool(a, 'get_record', { collection: 'jobs', id: 'job-b' })).body.result.content[0].text, /not_found/);
    const list = (await tool(a, 'list_records', { collection: 'jobs' })).body.result.structuredContent.records;
    assert.ok(list.length && list.every((j) => !/Bravo/.test(j.title)));
    const mine = await call(app, { url: '/api/v1/connectors', token: B.token });
    assert.deepEqual(mine.body.data, []);
  });

  test('every tool states every hint, a title and its sign-in; the profile is stable', async () => {
    const a = await connect(office, 'write');
    const tools = (await rpc(a.access_token, 'tools/list')).body.result.tools;
    for (const x of tools) {
      assert.ok(x.title && x.name.length <= 64, x.name);
      for (const h of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) assert.equal(typeof x.annotations[h], 'boolean', `${x.name} ${h}`);
      assert.equal(x.securitySchemes[0].type, 'oauth2');
      assert.deepEqual(x._meta.securitySchemes, x.securitySchemes);
      assert.equal(x.securitySchemes[0].scopes.includes('fishtape.write'), !x.annotations.readOnlyHint, x.name);
    }
    assert.equal(tools.filter((x) => x._meta['openai/profile'] === true).length, 1);
    const p1 = (await tool(a.access_token, 'get_profile', {})).body.result.structuredContent;
    const p2 = (await tool((await connect(office)).access_token, 'get_profile', {})).body.result.structuredContent;
    assert.equal(p1.id, p2.id);
    assert.equal(p1.nickname, 'Alpha Electric');
    assert.ok(!p1.id.includes(office.userId));
    const key = await apiKey(app, A.token, ['*:read']);
    assert.ok(!(await toolNames(key)).includes('get_profile'), 'an API key is not a person');
  });

  test('every plan can connect an app', async () => {
    const { access_token: a } = await connect(office);
    await t.superPool.query("UPDATE tenants SET plan = 'starter' WHERE id = $1", [A.tenantId]);
    try { assert.equal((await rpc(a, 'tools/list')).status, 200); } finally { await t.superPool.query("UPDATE tenants SET plan = 'trial' WHERE id = $1", [A.tenantId]); }
  });
});

describe('ending a connection', { skip }, () => {
  test('the list shows a person their own, owners everyone\'s; Disconnect works at once', async () => {
    const mine = await connect(office, 'write');
    const theirs = await connect(A);
    await rpc(mine.access_token, 'ping');
    const list = (await call(app, { url: '/api/v1/connectors', token: office.token })).body;
    assert.equal(list.url, RESOURCE);
    assert.ok(list.data.length && list.data.every((x) => x.mine));
    assert.ok(!JSON.stringify(list).includes('hash'));
    const row = list.data.find((x) => x.access === 'write' && x.lastUsedAt);
    assert.equal(row.name, 'Claude');
    const all = (await call(app, { url: '/api/v1/connectors', token: A.token })).body;
    assert.equal(all.all, true);
    const ownerRow = all.data.find((x) => x.mine);
    assert.ok(all.data.some((x) => !x.mine));
    assert.equal((await call(app, { method: 'DELETE', url: `/api/v1/connectors/${ownerRow.id}`, token: office.token })).status, 404, 'not someone else\'s');
    assert.equal((await call(app, { method: 'DELETE', url: `/api/v1/connectors/${ownerRow.id}`, token: B.token })).status, 404, 'not another company\'s');
    for (const x of all.data) assert.equal((await call(app, { method: 'DELETE', url: `/api/v1/connectors/${x.id}`, token: A.token })).status, 204);
    for (const x of [mine, theirs]) { assert.equal((await rpc(x.access_token, 'ping')).status, 401); assert.equal((await refresh(x.refresh_token)).body.error, 'invalid_grant'); }
    assert.deepEqual((await call(app, { url: '/api/v1/connectors', token: A.token })).body.data, []);
  });

  test('the app can end it (RFC 7009); unknown tokens and other apps change nothing', async () => {
    const a = await connect(office);
    assert.equal((await post('revoke', { token: 'nonsense', client_id: CLAUDE })).status, 200);
    assert.equal((await post('revoke', { token: a.refresh_token, client_id: CHATGPT })).status, 200);
    assert.equal((await rpc(a.access_token, 'ping')).status, 200);
    assert.equal((await post('revoke', { token: a.refresh_token, client_id: CLAUDE })).status, 200);
    assert.equal((await rpc(a.access_token, 'ping')).status, 401);
  });

  test('role changes apply on the next call; turning someone off or removing them ends it for good', async () => {
    const m = { ...(await addMember(t, app, A.tenantId, { role: 'office' })), tenantId: A.tenantId };
    const a = await connect(m, 'write');
    const patch = (body) => call(app, { method: 'PATCH', url: `/api/v1/members/${m.membershipId}`, token: A.token, body });
    assert.equal((await tool(a.access_token, 'list_records', { collection: 'invoices' })).body.result.isError, undefined);
    assert.equal((await patch({ role: 'apprentice' })).status, 200);
    assert.equal((await tool(a.access_token, 'list_records', { collection: 'invoices' })).body.result.isError, true);
    // Made an admin without two-step sign-in: the app would lock them out until it is set up, so does this.
    await patch({ role: 'admin' });
    assert.equal((await rpc(a.access_token, 'ping')).status, 401);
    await patch({ role: 'office' });
    assert.equal((await rpc(a.access_token, 'ping')).status, 200);
    await patch({ status: 'disabled' });
    assert.equal((await rpc(a.access_token, 'ping')).status, 401);
    await patch({ status: 'active' });
    assert.equal((await rpc(a.access_token, 'ping')).status, 401, 'back in the company, but the old connection stays ended');
    const token = (await call(app, { method: 'POST', url: '/api/v1/auth/login', body: { email: m.email, password: m.password, mode: 'bearer' } })).body.token;
    const b = await connect({ ...m, token });
    assert.equal((await call(app, { method: 'DELETE', url: `/api/v1/members/${m.membershipId}`, token: A.token })).status, 204);
    assert.equal((await rpc(b.access_token, 'ping')).status, 401);
    assert.equal((await refresh(b.refresh_token)).body.error, 'invalid_grant');
  });

  test('a password change, a disabled account and a closed company end it too', async () => {
    const m = { ...(await addMember(t, app, A.tenantId, { role: 'office' })), tenantId: A.tenantId };
    const a = await connect(m);
    const sql = (q, p) => t.superPool.query(q, p);
    await sql("UPDATE users SET status = 'disabled' WHERE id = $1", [m.userId]);
    assert.equal((await rpc(a.access_token, 'ping')).status, 401);
    await sql("UPDATE users SET status = 'active' WHERE id = $1", [m.userId]);
    await sql("UPDATE tenants SET status = 'suspended' WHERE id = $1", [A.tenantId]);
    assert.equal((await rpc(a.access_token, 'ping')).status, 401);
    await sql("UPDATE tenants SET status = 'active' WHERE id = $1", [A.tenantId]);
    assert.equal((await rpc(a.access_token, 'ping')).status, 200);
    const pw = await call(app, { method: 'POST', url: '/api/v1/auth/password/change', token: m.token, body: { currentPassword: m.password, newPassword: 'a much longer passphrase 42' } });
    assert.ok(pw.status < 300, JSON.stringify(pw.body));
    assert.equal((await rpc(a.access_token, 'ping')).status, 401);
    assert.equal((await refresh(a.refresh_token)).body.error, 'invalid_grant');
  });
});

describe('registered apps, limits and clean-up', { skip }, () => {
  const register = (body, on = app) => on.inject({ method: 'POST', url: '/api/oauth/register', payload: body });

  test('an app can register (RFC 7591) and connect; secrets and bad addresses are refused', async () => {
    const r = await register({ client_name: 'My \u202eInspector\n', redirect_uris: ['http://localhost:6274/oauth/callback'], token_endpoint_auth_method: 'none' });
    assert.equal(r.statusCode, 201);
    const c = r.json();
    assert.match(c.client_id, /^ftc_/);
    assert.equal(c.client_name, 'My Inspector');
    assert.equal(c.client_secret, undefined);
    const code = await getCode(office, { params: { client_id: c.client_id, redirect_uri: 'http://localhost:7000/oauth/callback' } });
    const ok = await exchange(code, { client_id: c.client_id, redirect_uri: 'http://localhost:7000/oauth/callback' });
    assert.equal(ok.status, 200);
    for (const [body, error] of [
      [{ redirect_uris: ['http://evil.example/cb'] }, 'invalid_redirect_uri'], [{ redirect_uris: ['javascript:alert(1)'] }, 'invalid_redirect_uri'], [{ redirect_uris: ['https://a.example/cb#x'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: [] }, 'invalid_redirect_uri'], [{}, 'invalid_redirect_uri'], [{ redirect_uris: ['https://a.example/cb'], token_endpoint_auth_method: 'client_secret_post' }, 'invalid_client_metadata'],
    ]) {
      const bad = await register(body);
      assert.equal(bad.statusCode, 400);
      assert.equal(bad.json().error, error, JSON.stringify(body));
    }
    assert.equal((await post('token', { grant_type: 'refresh_token', refresh_token: 'x', client_id: `ftc_${'a'.repeat(32)}` })).status, 401);
  });

  test('registrations are capped over the whole server', async () => {
    await t.superPool.query("INSERT INTO connector_clients (id, name, redirect_uris) SELECT 'ftc_' || lpad(i::text, 32, '0'), 'flood', ARRAY['https://a.example/cb'] FROM generate_series(1, 1000) i");
    const r = await register({ redirect_uris: ['https://a.example/cb'] });
    assert.equal(r.statusCode, 429);
    assert.equal(r.json().error, 'temporarily_unavailable');
    await t.superPool.query("UPDATE connector_clients SET created_at = now() - interval '2 days' WHERE name = 'flood'");
  });

  test('the daily clean-up drops spent codes, ended tokens and unused apps, nothing else', async () => {
    const a = await connect(office);
    await t.superPool.query("UPDATE connector_codes SET expires_at = now() - interval '2 days'");
    const r = await HANDLERS.purge_expired({ db: t.db });
    assert.ok(r.connectors >= 1000);
    assert.equal((await t.superPool.query("SELECT count(*)::int AS n FROM connector_clients WHERE name = 'flood'")).rows[0].n, 0);
    assert.equal((await t.superPool.query('SELECT count(*)::int AS n FROM connector_codes')).rows[0].n, 0);
    assert.equal((await t.superPool.query('SELECT count(*)::int AS n FROM connector_clients')).rows[0].n, 1, 'the app in use stays');
    assert.equal((await rpc(a.access_token, 'ping')).status, 200);
  });

  test('a person has at most 25 connections', async () => {
    const m = { ...(await addMember(t, app, A.tenantId, { role: 'office' })), tenantId: A.tenantId };
    await t.superPool.query(`INSERT INTO connector_grants (tenant_id, user_id, client_id, client_name, redirect_host, scopes, resource, expires_at)
      SELECT $1, $2, $3, 'Claude', 'claude.ai', ARRAY['fishtape.read'], $4, now() + interval '1 day' FROM generate_series(1, 25)`, [A.tenantId, m.userId, CLAUDE, RESOURCE]);
    const page = pageData(await authorize({ code_challenge: pkce().challenge }));
    const r = await allow(m.token, page.request, A.tenantId);
    assert.equal(r.status, 409);
    assert.match(r.body.error.message, /Disconnect one first/);
  });

  test('every public route has a limit per address', async () => {
    const { app: limited } = await startApp(t, { env: { RATE_LIMIT: 'on' }, fetchClientDocument });
    const flood = async (n, fn) => { let last; for (let i = 0; i < n; i++) last = await fn(i); return last; };
    assert.equal((await flood(61, () => limited.inject('/api/oauth/authorize'))).statusCode, 429);
    assert.equal((await flood(31, () => register({}, limited))).statusCode, 429);
    assert.equal((await flood(121, () => post('revoke', {}, { on: limited }))).status, 429);
    const token = await flood(601, () => post('token', {}, { on: limited }));
    assert.equal(token.status, 429);
    assert.equal(token.body.error, 'temporarily_unavailable');
    assert.equal((await flood(601, () => limited.inject('/.well-known/oauth-authorization-server'))).statusCode, 429);
    // A new made-up token each time does not get around it.
    assert.equal((await flood(601, (i) => rpc(`fto_at_${String(i).padStart(43, '0')}`, 'ping', null, {}, limited))).status, 429);
    await limited.close();
  });
});

describe('isolation in the database', { skip }, () => {
  test('the app role reads none of it without a company, only its own with one, and never by hash', async () => {
    const a = await connect(A);
    for (const table of ['connector_grants', 'connector_codes', 'connector_tokens']) {
      assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, table);
      const n = await t.db.withTenant({ tenantId: B.tenantId }, async (tx) => (await tx.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
      assert.equal(n, 0, `${table} from another company`);
    }
    assert.equal((await t.db.query('SELECT connector_tenant($1) AS id', [sha256(a.access_token)])).rows[0].id, A.tenantId);
    assert.equal((await t.db.query('SELECT connector_tenant($1) AS id', [sha256('x')])).rows[0].id, null);
    const { rows } = await t.superPool.query("SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'fishtape_hq' AND table_name IN ('connector_codes', 'connector_tokens')");
    assert.deepEqual(rows, []);
  });
});

describe('protocol 2026-07-28', { skip }, () => {
  const V = '2026-07-28';
  const META = { 'io.modelcontextprotocol/protocolVersion': V, 'io.modelcontextprotocol/clientCapabilities': {} };
  const modern = (token, method, params = {}, headers = {}) => rpc(token, method, { ...params, _meta: META }, { 'mcp-protocol-version': V, 'mcp-method': method, ...headers });

  test('discover, list and call work without a handshake', async () => {
    const { access_token: a } = await connect(office);
    const d = await modern(a, 'server/discover');
    assert.equal(d.status, 200);
    assert.equal(d.body.result.resultType, 'complete');
    assert.ok(d.body.result.supportedVersions.includes(V));
    assert.equal(d.body.result._meta['io.modelcontextprotocol/serverInfo'].name, 'fishtape');
    const l = await modern(a, 'tools/list');
    assert.equal(l.body.result.cacheScope, 'private');
    assert.ok(l.body.result.ttlMs > 0 && l.body.result.tools.length > 5);
    const c = await modern(a, 'tools/call', { name: 'get_profile', arguments: {} }, { 'mcp-name': `=?base64?${Buffer.from('get_profile').toString('base64')}?=` });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(c.body.result.structuredContent.email, office.email);
    const step = await modern(a, 'tools/call', { name: 'create_record', arguments: {} }, { 'mcp-name': 'create_record' });
    assert.equal(step.status, 403);
    assert.match(step.headers['www-authenticate'], /insufficient_scope/);
  });

  test('headers that do not match, unknown versions and unknown methods get the errors the spec names', async () => {
    const { access_token: a } = await connect(office);
    const code = (r) => [r.status, r.body.error.code];
    assert.deepEqual(code(await modern(a, 'tools/list', {}, { 'mcp-method': 'tools/call' })), [400, -32020]);
    assert.deepEqual(code(await modern(a, 'tools/list', {}, { 'mcp-protocol-version': '2025-11-25' })), [400, -32020]);
    assert.deepEqual(code(await modern(a, 'tools/call', { name: 'get_profile' }, { 'mcp-name': 'other' })), [400, -32020]);
    const un = await rpc(a, 'tools/list', { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } }, { 'mcp-protocol-version': '2099-01-01', 'mcp-method': 'tools/list' });
    assert.deepEqual(code(un), [400, -32022]);
    assert.equal(un.body.error.data.requested, '2099-01-01');
    assert.ok(un.body.error.data.supported.includes(V));
    assert.deepEqual(code(await modern(a, 'initialize')), [404, -32601]);
    assert.deepEqual(code(await rpc(a, 'tools/list', {}, { 'mcp-protocol-version': V, 'mcp-method': 'tools/list' })), [400, -32602]);
  });
});

describe('Google and Microsoft sign-in from the connect page', { skip }, () => {
  test('comes back to the connect page, also when it fails; a normal sign-in still goes to the app', async () => {
    let claims;
    const fake = { authorizationUrl: async ({ state }) => `https://accounts.example/?state=${state}`, callback: async () => claims };
    const { app: sso } = await startApp(t, { oidcProviders: { google: fake }, fetchClientDocument });
    const trip = async (query) => {
      const start = await sso.inject(`/api/v1/auth/oidc/google/start${query}`);
      const cookie = start.cookies.find((c) => c.name === 'ft_oidc');
      return sso.inject({ url: '/api/v1/auth/oidc/google/callback?code=x&state=y', headers: { cookie: `ft_oidc=${cookie.value}` } });
    };
    claims = { subject: 'g-1', email: office.email, emailVerified: true, name: 'Office' };
    assert.equal((await trip('?connect=1')).headers.location, `${ORIGIN}/api/oauth/resume`);
    assert.equal((await trip('')).headers.location, `${ORIGIN}/#/`);
    claims = { subject: 'g-2', email: 'nobody@example.test', emailVerified: false };
    assert.equal((await trip('?connect=1')).headers.location, `${ORIGIN}/api/oauth/resume?error=no_account`);
    const page = await sso.inject('/api/oauth/resume');
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /ft-connect-resume/);
    await sso.close();
  });
});

describe('interop', { skip }, () => {
  test('the official MCP SDK client finds the sign-in, registers, connects, refreshes and calls tools', async () => {
    const port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)); }); });
    const origin = `http://127.0.0.1:${port}`;
    const { app: live } = await startApp(t, { env: { PUBLIC_ORIGIN: origin } });
    await live.listen({ port, host: '127.0.0.1' });
    const store = {};
    const provider = {
      redirectUrl: 'http://127.0.0.1:39999/callback',
      clientMetadata: { client_name: 'SDK test', redirect_uris: ['http://127.0.0.1:39999/callback'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
      clientInformation: () => store.client, saveClientInformation: (c) => { store.client = c; },
      tokens: () => store.tokens, saveTokens: (x) => { store.tokens = x; store.saves = (store.saves || 0) + 1; },
      saveCodeVerifier: (v) => { store.verifier = v; }, codeVerifier: () => store.verifier,
      redirectToAuthorization: (u) => { store.authorizeUrl = u; },
    };
    const url = new URL(`${origin}/api/mcp`);
    try {
      const first = new StreamableHTTPClientTransport(url, { authProvider: provider });
      await assert.rejects(new Client({ name: 'sdk', version: '1' }).connect(first), UnauthorizedError);
      assert.equal(store.authorizeUrl.searchParams.get('resource'), url.href);
      const page = await fetch(store.authorizeUrl);
      const r = await fetch(`${origin}/api/v1/connectors/allow`, {
        method: 'POST', headers: { authorization: `Bearer ${office.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ request: pageData({ body: await page.text() }).request, tenantId: A.tenantId, access: 'write' }),
      });
      await first.finishAuth(new URL((await r.json()).redirect).searchParams.get('code'));

      const client = new Client({ name: 'sdk', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
      const { tools } = await client.listTools();
      assert.ok(tools.some((x) => x.name === 'create_record'));
      assert.equal((await client.callTool({ name: 'get_profile', arguments: {} })).structuredContent.nickname, 'Alpha Electric');
      // The access token ends: the client refreshes by itself and goes on.
      await t.superPool.query('UPDATE connector_tokens SET expires_at = now() WHERE token_hash = $1', [sha256(store.tokens.access_token)]);
      assert.equal((await client.callTool({ name: 'cec_motor', arguments: { hp: '5', volts: 230, phase: 1 } })).structuredContent.fullLoadAmps, 28);
      assert.equal(store.saves, 2);
      await client.close();
    } finally { await live.close(); }
  });
});
