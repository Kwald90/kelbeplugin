// Connected apps, the parts without a database: reading an app's metadata document safely (no private
// addresses, no oversize or odd answers), redirect matching, names, PKCE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, createClients, describeClient, isDocumentClientId, isPublicAddress, publicLookup, readClientDocument } from '../src/connectors/clients.js';
import { parseScopes, pkceMatches, redirectAllowed, redirectWith, validRedirectUri } from '../src/connectors/oauth.js';
import { problemPage, connectPage } from '../src/connectors/pages.js';

const ID = 'https://app.example/client.json';
const doc = (o = {}) => JSON.stringify({ client_id: ID, client_name: 'App', redirect_uris: ['https://app.example/cb'], ...o });

test('client ids that are documents: https, a path, no tricks', () => {
  assert.ok(isDocumentClientId(ID));
  for (const id of ['http://app.example/c', 'https://app.example', 'https://app.example/', 'https://app.example/a/../c', 'https://APP.example/c', 'https://app.example:8443/c', 'https://app.example/c#x',
    'https://u:p@app.example/c', 'https://127.0.0.1/c', 'https://[::1]/c', 'https://2130706433/c', 'https://localhost/c', 'https://app.example./c', `https://app.example/${'a'.repeat(2000)}`, '', null, 5]) {
    assert.equal(isDocumentClientId(id), false, String(id).slice(0, 60));
  }
});

test('only public addresses are ever read', () => {
  for (const ip of ['8.8.8.8', '160.79.104.10', '2606:4700::1111']) assert.ok(isPublicAddress(ip), ip);
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.9', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'ff02::1', 'nonsense']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
});

test('a name with one private address among public ones is refused; the checked address is the one used', async () => {
  const look = (found, options) => new Promise((resolve) => publicLookup((h, o, cb) => cb(null, found))('x.example', options, (err, a, f) => resolve({ err, a, f })));
  const pub = { address: '8.8.8.8', family: 4 };
  assert.deepEqual(await look([pub], {}), { err: null, a: '8.8.8.8', f: 4 });
  assert.deepEqual((await look([pub], { all: true })).a, [pub]);
  assert.equal((await look([pub, { address: '127.0.0.1', family: 4 }], {})).err.code, 'EPRIVATE');
  assert.equal((await look([], {})).err.code, 'EPRIVATE');
});

test('a document must name itself, hold no secret and allow public clients with codes', () => {
  assert.deepEqual(readClientDocument(ID, doc()).redirectUris, ['https://app.example/cb']);
  assert.ok(readClientDocument(ID, doc({ token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] })));
  for (const text of ['{', '[]', 'null', doc({ client_id: `${ID}?x` }), doc({ client_secret: 'x' }), doc({ client_name: ' \u200b ' }), doc({ client_name: 7 }), doc({ redirect_uris: [] }), doc({ redirect_uris: ['http://a.example/'] }),
    doc({ redirect_uris: 'https://app.example/cb' }), doc({ token_endpoint_auth_method: 'private_key_jwt' }), doc({ grant_types: ['implicit'] }), doc({ response_types: ['token'] })]) {
    assert.throws(() => readClientDocument(ID, text), (e) => e.oauth === 'invalid_client', text.slice(0, 80));
  }
});

test('documents are cached as told, failures briefly, and the number of reads is capped', async () => {
  let reads = 0;
  let clock = 1_000_000_000_000;
  let fail = false;
  const clients = createClients({ db: {}, now: () => clock, fetchDocument: async (url) => { reads++; if (fail) throw new Error('down'); return { text: doc({ client_id: url }), cacheControl: 'public, max-age=120' }; } });
  await clients.find(ID); await clients.find(ID);
  assert.equal(reads, 1);
  clock += 121_000;
  fail = true;
  await assert.rejects(clients.find(ID)); await assert.rejects(clients.find(ID));
  assert.equal(reads, 2, 'a failure is not retried at once');
  fail = false;
  clock += 31_000;
  await clients.find(ID);
  assert.equal(reads, 3);
  clock += 60_000;
  for (let i = 0; i < 60; i++) await clients.find(`https://app.example/${i}.json`);
  await assert.rejects(clients.find('https://app.example/one-more.json'), (e) => e.statusCode === 429);
  assert.equal(reads, 63);
});

test('redirect addresses match exactly; only a loopback port may differ', () => {
  const reg = ['https://app.example/cb', 'http://127.0.0.1/cb'];
  assert.ok(redirectAllowed(reg, 'https://app.example/cb'));
  assert.ok(redirectAllowed(reg, 'http://127.0.0.1:5000/cb'));
  for (const u of ['https://app.example/cb/', 'https://app.example:444/cb', 'https://app.example/cb?a=1', 'http://127.0.0.1:5000/cb?a=1', 'http://localhost:5000/cb', 'https://127.0.0.1:5000/cb', 'http://app.example/cb', 'https://app.example/%63b', undefined]) {
    assert.equal(redirectAllowed(reg, u), false, String(u));
  }
  for (const u of ['http://app.example/cb', 'ftp://a.example/', 'javascript:alert(1)', 'data:text/html,x', 'myapp://cb', 'https://a.example/#f', 'https://u@a.example/', 'https://a.example/\\evil', 'https://a.example/ x', '']) {
    assert.equal(validRedirectUri(u), false, u);
  }
  assert.equal(redirectWith('https://app.example/cb?keep=1', { code: 'a&b', state: undefined }, { publicOrigin: 'https://f.example' }), 'https://app.example/cb?keep=1&code=a%26b&iss=https%3A%2F%2Ff.example');
});

test('an app is called Claude only when the answer goes to Claude', () => {
  const claim = { id: ID, kind: 'document', name: 'Claude' };
  assert.equal(describeClient(claim, 'https://app.example/cb').known, false);
  assert.equal(describeClient(claim, 'http://localhost:1/cb').known, false);
  assert.equal(describeClient({ id: 'ftc_x', kind: 'registered', name: 'Claude' }, 'http://localhost:1/cb').known, false);
  assert.deepEqual(describeClient({ id: 'ftc_x', kind: 'registered', name: 'Whatever' }, 'https://claude.ai/api/mcp/auth_callback').name, 'Claude');
  assert.equal(describeClient({ id: 'https://claude.ai/oauth/claude-code-client-metadata', kind: 'document', name: 'Claude Code' }, 'http://localhost:1/callback').known, true);
});

test('names lose control and direction characters; pages escape everything', () => {
  assert.equal(cleanName('A\u202eB\u0000\n  C\u200b'), 'A B C');
  assert.equal(cleanName('x'.repeat(300)).length, 100);
  const evil = '"><script>alert(1)</script>';
  for (const html of [connectPage({ app: { name: evil } }), problemPage({ title: evil, text: evil, back: { href: `https://a.example/?${evil}`, host: evil } })]) assert.ok(!html.includes('<script>alert'));
});

test('scopes and PKCE', () => {
  assert.deepEqual(parseScopes('fishtape.write other'), ['fishtape.read', 'fishtape.write']);
  assert.deepEqual(parseScopes('fishtape.read'), ['fishtape.read']);
  assert.deepEqual(parseScopes('openid'), []);
  // RFC 7636 appendix B
  assert.ok(pkceMatches('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'));
  assert.equal(pkceMatches('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'), false);
  assert.equal(pkceMatches(undefined, 'x'), false);
});
