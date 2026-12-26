// Connected apps end to end (docs/ai/connectors.md): embedded Postgres 17 + the API (in-process) + a
// static server that proxies /api/ and /.well-known/oauth-* like nginx + headless Chrome over CDP.
//   an office person on a phone, sent by Claude: signs in on the connect page, sees who is asking, picks
//     read and write, connects; the code works once, and the app shows up in Connected apps;
//   an app nobody knows, an app on this computer, a person in two companies, Cancel, a bad link;
//   the owner on a desktop sees everyone's apps and disconnects one; its token stops at once.
// Chrome can't reach the internet (host-resolver-rules), so nothing is ever sent to Claude or ChatGPT.
// All names are made up.
//
//   cd server && npm ci
//   node electrical-app/tests/e2e/connectors.e2e.mjs [scratch dir]     screenshots land in the scratch dir
import { spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as netServer } from 'node:net';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, extname, normalize, resolve as resolvePath } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';

const WT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRATCH = process.argv[2] || mkdtempSync(join(tmpdir(), 'fishtape-connectors-e2e-'));
mkdirSync(SCRATCH, { recursive: true });
const SERVER = join(WT, 'server');
const APPDIR = join(WT, 'electrical-app');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const mod = (p) => import(pathToFileURL(join(SERVER, p)).href);
const ESM = { 'embedded-postgres': 'dist/index.js', otplib: 'dist/index.js', pg: 'esm/index.mjs' };
const pkg = (name) => import(pathToFileURL(join(SERVER, 'node_modules', name, ESM[name])).href);

const EmbeddedPostgres = (await pkg('embedded-postgres')).default;
const pg = (await pkg('pg')).default;
const { generate } = await pkg('otplib');
const { runPsqlScript } = await mod('test/support/psql-lite.js');
const { migrate } = await mod('src/migrate.js');
const { createDb, createPool } = await mod('src/db.js');
const { readConfig } = await mod('src/config.js');
const { buildApp } = await mod('src/app.js');
const { createTenantWithOwner } = await mod('src/services/tenants.js');
const { hashSecret } = await mod('src/auth/passwords.js');

const results = [];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pw = () => randomBytes(18).toString('base64url');
const J = JSON.stringify;
const freePort = () => new Promise((resolve, reject) => {
  const s = netServer(); s.unref(); s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// ---------- Postgres, people, API, static + proxy ----------
const pgPort = await freePort();
const superPw = pw();
const pgServer = new EmbeddedPostgres({ databaseDir: join(SCRATCH, `pg-${Date.now()}`, 'data'), port: pgPort, user: 'postgres', password: superPw, authMethod: 'scram-sha-256', persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
await pgServer.initialise();
await pgServer.start();
const roles = { owner_password: pw(), app_password: pw(), hq_password: pw() };
await runPsqlScript(readFileSync(join(SERVER, 'db/bootstrap.sql'), 'utf8'), `postgres://postgres:${encodeURIComponent(superPw)}@127.0.0.1:${pgPort}/postgres`, roles);
const dbUrl = (user, p) => `postgres://${user}:${encodeURIComponent(p)}@127.0.0.1:${pgPort}/fishtape`;
const ownerClient = new pg.Client({ connectionString: dbUrl('fishtape_owner', roles.owner_password) });
await ownerClient.connect();
await migrate(ownerClient);
const superDb = new pg.Client({ connectionString: dbUrl('postgres', superPw) });
await superDb.connect();
const db = createDb({ app: createPool(dbUrl('fishtape_app', roles.app_password), { max: 8 }) });

const people = {};
for (const [key, company, name] of [['owner', 'Northline Electric', 'Riley Hart'], ['other', 'Lakeside Controls', 'Jo Mercer']]) {
  const p = { email: `${key}@example.test`, password: `pw-${randomBytes(10).toString('hex')}` };
  const r = await createTenantWithOwner(db, { name: company, owner: { ...p, displayName: name } });
  people[key] = { ...p, tenantId: r.tenant.id, userId: r.userId };
}
async function member(key, name, role, tenantIds) {
  const p = { email: `${key}@example.test`, password: `pw-${randomBytes(10).toString('hex')}` };
  const u = await superDb.query('INSERT INTO users (email, display_name, password_hash, password_changed_at) VALUES ($1, $2, $3, now()) RETURNING id', [p.email, name, await hashSecret(p.password)]);
  for (const t of tenantIds) await superDb.query('INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)', [t, u.rows[0].id, role]);
  people[key] = { ...p, userId: u.rows[0].id, tenantId: tenantIds[0] };
}
await member('casey', 'Casey Doyle', 'office', [people.owner.tenantId]);
await member('morgan', 'Morgan Bell', 'office', [people.owner.tenantId, people.other.tenantId]);

const DOCS = {
  'https://claude.ai/oauth/mcp-oauth-client-metadata': { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] },
  'https://chatgpt.com/oauth/client.json': { client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] },
  'https://claude.ai/oauth/claude-code-client-metadata': { client_name: 'Claude Code', redirect_uris: ['http://localhost/callback'] },
  'https://quick-quotes.example/client.json': { client_name: 'Claude', redirect_uris: ['https://quick-quotes.example/cb'] },
};
const fetchClientDocument = async (url) => ({ text: J({ client_id: url, token_endpoint_auth_method: 'none', ...DOCS[url] }), cacheControl: 'max-age=300' });

const apiPort = await freePort();
const webPort = await freePort();
const ORIGIN = `http://localhost:${webPort}`;
const config = readConfig({ APP_ENV: 'local', PUBLIC_ORIGIN: ORIGIN, DATABASE_URL: dbUrl('fishtape_app', roles.app_password), RATE_LIMIT: 'off', LOG_LEVEL: 'warn', PORT: String(apiPort) });
const api = await buildApp({ config, db, fetchClientDocument });
await api.listen({ port: apiPort, host: '127.0.0.1' });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const web = createServer((rq, rs) => {
  const url = new URL(rq.url, ORIGIN);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.well-known/oauth-')) {
    const up = httpRequest({ host: '127.0.0.1', port: apiPort, method: rq.method, path: rq.url, headers: { ...rq.headers, 'x-forwarded-for': '127.0.0.1' } }, (r) => { rs.writeHead(r.statusCode, r.headers); r.pipe(rs); });
    up.on('error', () => { if (!rs.headersSent) { rs.writeHead(502); rs.end(); } });
    rq.pipe(up);
    return;
  }
  let p = normalize(join(APPDIR, decodeURIComponent(url.pathname)));
  if (!p.startsWith(resolvePath(APPDIR))) { rs.writeHead(403); rs.end(); return; }
  if (existsSync(p) && statSync(p).isDirectory()) p = join(p, 'index.html');
  if (!existsSync(p)) { rs.writeHead(404, { 'content-type': 'text/plain' }); rs.end('not found'); return; }
  rs.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  rs.end(readFileSync(p));
});
await new Promise((r) => web.listen(webPort, '127.0.0.1', r));

// ---------- Chrome over CDP ----------
const cdpPort = await freePort();
const profile = join(SCRATCH, `chrome-${Date.now()}`);
mkdirSync(profile, { recursive: true });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${cdpPort}`, '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore' });
let version = null;
for (let i = 0; i < 100 && !version; i++) { await sleep(200); try { version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json(); } catch { /* not up yet */ } }
if (!version) throw new Error('Chrome did not start');
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const waiting = new Map();
const listeners = new Set();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && waiting.has(msg.id)) { const { res, rej } = waiting.get(msg.id); waiting.delete(msg.id); if (msg.error) rej(new Error(msg.error.message)); else res(msg.result); } else for (const fn of listeners) fn(msg);
};
const browserSend = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; waiting.set(id, { res, rej }); ws.send(J({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });

const pages = [];
async function openPage(name, { width, height, mobile, dark = false }) {
  const { browserContextId } = await browserSend('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await browserSend('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await browserSend('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p) => browserSend(m, p, sessionId);
  const errors = [];
  const left = []; // navigations away from Fishtape
  listeners.add((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
    else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    else if (msg.method === 'Log.entryAdded' && /Content Security Policy/i.test(msg.params.entry.text)) errors.push(msg.params.entry.text);
    else if (msg.method === 'Page.frameRequestedNavigation' && !msg.params.url.startsWith(ORIGIN)) left.push(msg.params.url);
  });
  for (const m of ['Runtime.enable', 'Page.enable', 'Log.enable']) await send(m);
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  const scheme = (d) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: d ? 'dark' : 'light' }] });
  await scheme(dark);
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const p = {
    name, evaluate, errors, left, scheme,
    async waitFor(expression, what, ms = 20000) {
      const end = Date.now() + ms;
      let last;
      while (Date.now() < end) { try { const v = await evaluate(expression); if (v) return v; } catch (e) { last = e.message; } await sleep(120); }
      throw new Error(`${name}: timed out waiting for ${what}${last ? ` (${last.split('\n')[0]})` : ''}`);
    },
    async goto(path) { await send('Page.navigate', { url: path.startsWith('http') ? path : ORIGIN + path }); await sleep(250); },
    fill: (sel, val) => evaluate(`(() => { const el = document.querySelector(${J(sel)}); if (!el) throw new Error('missing ' + ${J(sel)}); el.focus(); el.value = ${J(val)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    click: (text) => evaluate(`(() => { const el = [...document.querySelectorAll('button, a, summary, label')].reverse().find((b) => b.textContent.trim().startsWith(${J(text)})); if (!el) throw new Error('no button ' + ${J(text)}); el.click(); return true; })()`),
    text: () => evaluate('document.body.innerText'),
    /** The visible screen, and for the connect page (which scrolls inside itself) the whole card. */
    async shot(file, { whole = false } = {}) {
      if (whole) {
        const h = await evaluate('Math.ceil(document.querySelector(".gate").scrollHeight)');
        await send('Emulation.setDeviceMetricsOverride', { width, height: Math.max(h, height), deviceScaleFactor: mobile ? 2 : 1, mobile });
        await sleep(150);
      }
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(SCRATCH, `${file}.png`), Buffer.from(data, 'base64'));
      if (whole) await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
    },
    async both(file, o) { await scheme(false); await sleep(200); await p.shot(`${file}-light`, o); await scheme(true); await sleep(200); await p.shot(`${file}-dark`, o); await scheme(dark); },
    /** Nothing wider than the screen, no control smaller than a finger on phones. */
    async layout() {
      const bad = await evaluate(`(() => { const out = []; if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page is ' + document.documentElement.scrollWidth + ' wide');
        for (const el of document.querySelectorAll('.connect-card *, .conn-page *')) { const r = el.getBoundingClientRect(); if (r.width && r.right > innerWidth + 1) out.push('off screen: ' + el.className); }
        for (const el of document.querySelectorAll('.connect-card button, .connect-card a, .connect-card summary, .conn-page button, .conn-page a')) { const r = el.getBoundingClientRect(); if (r.height && r.height < 40) out.push('small: ' + el.textContent.trim().slice(0, 30) + ' ' + Math.round(r.height)); }
        return out; })()`);
      if (bad.length) throw new Error(bad.slice(0, 6).join('; '));
    },
  };
  pages.push(p);
  return p;
}

async function step(name, fn) {
  try { const d = await fn(); results.push({ name, ok: true }); log('PASS', name, d ?? ''); } catch (e) {
    results.push({ name, ok: false }); log('FAIL', name, e.message);
    for (const p of pages) await p.shot(`fail-${results.length}-${p.name}`).catch(() => {});
    throw e;
  }
}
const ok = (v, what) => { if (!v) throw new Error(what); };

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const authorizePath = (id, o = {}) => `/api/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: DOCS[id].redirect_uris[0], code_challenge: challenge, code_challenge_method: 'S256', resource: `${ORIGIN}/api/mcp`, state: 's1', scope: 'fishtape.read fishtape.write', ...o })}`;
const [CLAUDE, CHATGPT, CODE, UNKNOWN] = Object.keys(DOCS);
async function tokens(id, redirect) {
  const code = new URL(redirect).searchParams.get('code');
  const r = await fetch(`${ORIGIN}/api/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: id, redirect_uri: DOCS[id].redirect_uris[0], resource: `${ORIGIN}/api/mcp` }) });
  if (r.status !== 200) throw new Error(`token: ${r.status} ${await r.text()}`);
  return r.json();
}
const mcp = (token, method, params) => fetch(`${ORIGIN}/api/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: J({ jsonrpc: '2.0', id: 1, method, params }) });
const signIn = async (p, who) => { await p.waitFor('!!document.querySelector(".gate input[name=email]")', 'sign-in form'); await p.fill('input[name=email]', who.email); await p.fill('input[name=password]', who.password); await p.click('Sign in'); };
const consentReady = (p) => p.waitFor('!!document.querySelector(".connect-choices input")', 'the consent screen');
const away = (p, n = 1) => p.waitFor('true', 'x').then(async () => { for (let i = 0; i < 80 && p.left.length < n; i++) await sleep(100); ok(p.left.length >= n, 'the browser was not sent back'); return p.left.at(-1); });

let exitCode = 0;
try {
  const phone = await openPage('phone', { width: 390, height: 844, mobile: true });
  const desk = await openPage('desk', { width: 1280, height: 860, mobile: false });
  let claude;

  await step('signed out: the connect page asks for the normal sign-in, without demo or crew PIN', async () => {
    await phone.goto(authorizePath(CLAUDE));
    await phone.waitFor('!!document.querySelector(".gate input[name=email]")', 'sign-in');
    const text = await phone.text();
    ok(/Sign in to connect Claude/.test(text) && !/demo|crew/i.test(text), text);
    await phone.both('signin-phone');
    await phone.fill('input[name=email]', people.casey.email);
    await phone.fill('input[name=password]', 'not the password');
    await phone.click('Sign in');
    await phone.waitFor('!!document.querySelector(".gate-note.danger")', 'the wrong-password message');
  });

  await step('the consent screen names the app, where it goes, the person, company and access; read only is preset', async () => {
    await signIn(phone, people.casey);
    await consentReady(phone);
    const text = await phone.text();
    for (const want of ['Connect Claude to Fishtape?', 'claude.ai', 'Casey Doyle', 'Northline Electric', 'Read only', 'Read and write', 'never delete']) ok(text.includes(want), `missing: ${want}`);
    ok(await phone.evaluate('document.querySelector(".connect-choices input:checked").value === "read"'), 'read only is not preset');
    await phone.layout();
    await phone.both('consent-phone');
    await phone.click('What it can reach');
    await phone.click('Read and write');
    const reach = await phone.evaluate('[...document.querySelectorAll(".connect-reach li")].map((li) => li.innerText.replace(/\\s+/g, " ").trim())');
    ok(reach.some((x) => /^Jobs.*can change$/.test(x)), 'the write badges did not show');
    ok(reach.includes('Payments') && reach.includes('Payroll') && reach.includes('Company settings'), `says it can change what it cannot: ${reach.join(' | ')}`);
    await phone.both('consent-phone-whole', { whole: true });
  });

  await step('Connect sends the browser back to the app with a code that works', async () => {
    await phone.click('Connect Claude');
    const url = await away(phone);
    ok(url.startsWith('https://claude.ai/api/mcp/auth_callback?'), url);
    ok(new URL(url).searchParams.get('iss') === ORIGIN && new URL(url).searchParams.get('state') === 's1', 'iss or state is missing');
    claude = await tokens(CLAUDE, url);
    const r = await (await mcp(claude.access_token, 'tools/call', { name: 'create_record', arguments: { collection: 'clients', record: { name: 'Birch Street Bakery' } } })).json();
    ok(r.result?.structuredContent?.record?.id, J(r));
  });

  await step('Connected apps on the phone: listed with access and last use, reached from Account', async () => {
    await phone.goto('/#/account');
    await phone.evaluate('localStorage.setItem("ft.units", "metric"); true').catch(() => {});
    await phone.goto('/?r=1#/account');
    await phone.waitFor('!!document.querySelector("a[href=\'#/mcp\']")', 'the Connected apps row', 30000);
    await phone.evaluate('document.querySelector("a[href=\'#/mcp\']").click(); true');
    await phone.waitFor('!!document.querySelector("[data-connection]")', 'the connection');
    ok(/Read and write · Used just now/.test(await phone.text()), await phone.text());
    await sleep(600);
    await phone.layout();
    await phone.both('apps-phone');
    await phone.evaluate('document.querySelector("[data-connection]").click(); true');
    await phone.waitFor('!!document.querySelector("[data-act=disconnect]")', 'the details');
    await sleep(500);
    await phone.both('apps-phone-detail');
    await phone.click('Done');
    await phone.evaluate('document.querySelector("[data-guide=claude]").click(); true');
    await phone.waitFor('!!document.querySelector(".conn-guide")', 'the guide');
    await sleep(500);
    await phone.both('apps-phone-guide');
  });

  await step('an unknown app is named by its address with a warning; Cancel tells the app no', async () => {
    await desk.goto(authorizePath(UNKNOWN));
    await signIn(desk, people.morgan);
    await consentReady(desk);
    const text = await desk.text();
    ok(text.includes('Connect quick-quotes.example to Fishtape?') && /calls itself “Claude”/.test(text), text);
    await desk.layout();
    await desk.both('consent-desktop-unknown', { whole: true });
    await desk.click('Cancel');
    const url = new URL(await away(desk));
    ok(url.hostname === 'quick-quotes.example' && url.searchParams.get('error') === 'access_denied', url.href);
  });

  await step('Connected apps with nothing connected yet', async () => {
    await desk.goto('/');
    await desk.evaluate('localStorage.setItem("ft.units", "metric"); true');
    await desk.goto('/?r=1#/mcp');
    await desk.waitFor('/No apps connected/.test(document.body.innerText)', 'the empty state', 30000);
    await sleep(600);
    await desk.layout();
    await desk.both('apps-desktop-empty');
  });

  await step('a person in two companies picks one; the app gets that one', async () => {
    await desk.goto(authorizePath(CHATGPT));
    await consentReady(desk);
    await desk.both('consent-desktop');
    await desk.fill('select', people.other.tenantId);
    ok(/Lakeside Controls/.test(await desk.evaluate('document.querySelector("summary").textContent')), 'the company did not change');
    const n = desk.left.length;
    await desk.click('Connect ChatGPT');
    const t = await tokens(CHATGPT, await away(desk, n + 1));
    const r = await (await mcp(t.access_token, 'tools/call', { name: 'get_profile', arguments: {} })).json();
    ok(r.result.structuredContent.nickname === 'Lakeside Controls', J(r));
    await desk.goto(authorizePath(CHATGPT));
    await consentReady(desk);
    await desk.fill('select', people.owner.tenantId);
    await desk.click('Connect ChatGPT');
    await tokens(CHATGPT, await away(desk, n + 2));
  });

  await step('an app on this computer gets a warning of its own', async () => {
    await desk.goto(authorizePath(CODE, { redirect_uri: 'http://localhost:9/callback' }));
    await consentReady(desk);
    ok(/only continue if you just started this/i.test(await desk.text()), 'no warning');
    await desk.shot('consent-desktop-local-light', { whole: true });
  });

  await step('a bad link says so on a plain page', async () => {
    await desk.goto(authorizePath(CLAUDE, { redirect_uri: 'https://evil.example/cb' }));
    await desk.waitFor('/isn.t valid/.test(document.body.innerText)', 'the problem page');
    ok(!/evil/.test(await desk.text()), 'the address is repeated');
    await desk.both('problem-desktop');
  });

  await step('the owner sets up two-step sign-in, sees everyone\'s apps and disconnects one; it stops at once', async () => {
    const own = await openPage('owner', { width: 1280, height: 860, mobile: false });
    await own.goto(authorizePath(CLAUDE));
    await signIn(own, people.owner);
    await own.waitFor('!!document.querySelector(".secret")', 'two-step set-up');
    const secret = (await own.evaluate('document.querySelector(".secret").textContent')).replace(/\s+/g, '');
    await own.fill('.gate input.code-input', await generate({ secret }));
    await own.click('Turn on two-step sign-in');
    await own.waitFor('document.querySelectorAll(".codes li").length === 10', 'recovery codes');
    await own.evaluate('document.querySelector(".gate input[type=checkbox]").click(); true');
    await own.click('Continue');
    await consentReady(own);
    await own.click('Connect Claude');
    await tokens(CLAUDE, await away(own));
    await own.goto('/');
    await own.evaluate('localStorage.setItem("ft.units", "metric"); true');
    await own.goto('/?r=1#/mcp');
    await own.waitFor('document.querySelectorAll("[data-connection]").length === 3', 'three connections', 30000);
    const text = await own.text();
    ok(/casey doyle/i.test(text) && /morgan bell/i.test(text), text);
    await sleep(800);
    await own.layout();
    await own.both('apps-desktop');
    await own.evaluate('[...document.querySelectorAll("section")].find((s) => s.getAttribute("aria-label") === "Casey Doyle").querySelector("[data-connection]").click(); true');
    await own.waitFor('!!document.querySelector("[data-act=disconnect]")', 'the details');
    await own.evaluate('document.querySelector("[data-act=disconnect]").click(); true');
    await own.waitFor('/loses access for Casey Doyle/.test(document.body.innerText)', 'the question');
    await sleep(400);
    await own.shot('apps-desktop-confirm-light');
    await own.evaluate('[...document.querySelectorAll(".dialog button")].find((b) => b.textContent.trim() === "Disconnect").click(); true');
    await own.waitFor('document.querySelectorAll("[data-connection]").length === 2', 'the list without it');
    ok((await mcp(claude.access_token, 'ping')).status === 401, 'the token still works');
  });
} catch (e) { exitCode = 1; console.error(e.stack); } finally {
  const errors = pages.flatMap((p) => p.errors.map((e) => `${p.name}: ${e}`));
  console.log(`\n${results.filter((r) => r.ok).length} passed, ${results.filter((r) => !r.ok).length} failed; browser errors: ${errors.length}`);
  for (const e of errors.slice(0, 15)) console.log('   ', String(e).slice(0, 300));
  if (errors.length) exitCode = 1;
  try { ws.close(); } catch { /* closing */ }
  chrome.kill();
  web.close();
  await api.close();
  await db.close();
  await ownerClient.end(); await superDb.end();
  await pgServer.stop();
  console.log(`screenshots: ${SCRATCH}`);
  process.exit(exitCode);
}
