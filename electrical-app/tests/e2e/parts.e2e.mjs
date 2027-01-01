// Parts & prices end to end (docs/modules/parts.md): embedded Postgres 17, the API and the invoice reader in
// process, a static server that proxies /api/ like nginx and sends the production page policy, and headless
// Chrome over CDP. Every invoice, person and number is made up; no AI company is called (a stand-in answers).
//   owner on a desktop (1440 x 900): adds PDFs from three suppliers and one spreadsheet, corrects one, puts
//     lines on two jobs, files, brings in past purchases, looks at prices, a chart and a job's breakdown,
//     connects an AI account and has a scan read. Then the same screens on a phone and in the dark.
//   electrician on a phone: no Parts & prices, and no cost on the device.
//   activity (docs/modules/activity.md): people are told once, HQ sees screens and sticking points, never typing.
//
//   cd server && npm ci
//   node electrical-app/tests/e2e/parts.e2e.mjs [scratch dir] [invoices|projects|shelf|activity|emails|ai]   (one part, to run them at once)
import { spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as netServer } from 'node:net';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, rmSync, readdirSync, mkdtempSync } from 'node:fs';
import { join, extname, normalize, resolve as resolvePath } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';

const WT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRATCH = process.argv[2] || mkdtempSync(join(tmpdir(), 'fishtape-parts-e2e-'));
mkdirSync(SCRATCH, { recursive: true });
const PART = ['invoices', 'projects', 'shelf', 'activity', 'emails', 'ai', 'pay'].includes(process.argv[3]) ? process.argv[3] : 'all';
const SERVER = join(WT, 'server');
const APPDIR = join(WT, 'electrical-app');
const SLOW = Number(process.env.E2E_SLOW) || 1; // E2E_SLOW=4 waits four times as long, for a busy computer
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const mod = (p) => import(pathToFileURL(join(SERVER, p)).href);
const ESM = { 'embedded-postgres': 'dist/index.js', otplib: 'dist/index.js', pg: 'esm/index.mjs' };
const pkg = (name) => import(pathToFileURL(join(SERVER, 'node_modules', name, ESM[name])).href);

const EmbeddedPostgres = (await pkg('embedded-postgres')).default;
const pg = (await pkg('pg')).default;
const { runPsqlScript } = await mod('test/support/psql-lite.js');
const { migrate } = await mod('src/migrate.js');
const { createDb, createPool } = await mod('src/db.js');
const { readConfig } = await mod('src/config.js');
const { buildApp } = await mod('src/app.js');
const { seed } = await mod('src/seed.js');
const { hashSecret } = await mod('src/auth/passwords.js');
const { createRecords } = await mod('src/services/records.js');
const { createValidator } = await mod('src/schemas.js');
const { createMailStore } = await mod('src/email/storage.js');
const { importSupplierEmail } = await mod('src/services/supplier-mail.js');
const { setAnthropicClientFactory } = await mod('src/ai/client.js');
const { INVOICES, bilingualPdf, boldTwicePdf, boxedWorkbook, monthPdf, scanPdf, usPdf } = await mod('test/support/supplier-invoices.js');
const { invoicePdf } = await mod('test/support/pdf.js');
const { buildXlsx } = await import(pathToFileURL(join(APPDIR, 'js/lib/xlsx.js')).href);

const results = [];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pw = () => randomBytes(18).toString('base64url');
const J = JSON.stringify;
function freePort() {
  return new Promise((resolve, reject) => {
    const s = netServer(); s.unref(); s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const { generate } = await pkg('otplib');

// ---------- Postgres, API, static + proxy ----------
const pgDir = join(SCRATCH, `pg-${Date.now()}`);
const pgPort = await freePort();
const superPw = pw();
const pgServer = new EmbeddedPostgres({ databaseDir: join(pgDir, 'data'), port: pgPort, user: 'postgres', password: superPw, authMethod: 'scram-sha-256', persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
await pgServer.initialise();
await pgServer.start();
const superUrl = `postgres://postgres:${encodeURIComponent(superPw)}@127.0.0.1:${pgPort}/postgres`;
const roles = { owner_password: pw(), app_password: pw(), hq_password: pw() };
await runPsqlScript(readFileSync(join(SERVER, 'db/bootstrap.sql'), 'utf8'), superUrl, roles);
const dbUrl = (user, p) => `postgres://${user}:${encodeURIComponent(p)}@127.0.0.1:${pgPort}/fishtape`;
const ownerClient = new pg.Client({ connectionString: dbUrl('fishtape_owner', roles.owner_password) });
await ownerClient.connect();
await migrate(ownerClient);
const superDb = new pg.Client({ connectionString: `postgres://postgres:${encodeURIComponent(superPw)}@127.0.0.1:${pgPort}/fishtape` });
await superDb.connect();
const db = createDb({ app: createPool(dbUrl('fishtape_app', roles.app_password), { max: 8 }), hq: createPool(dbUrl('fishtape_hq', roles.hq_password), { max: 4 }) });
await seed({ db, ownerClient, log: () => {} });

// TG Electrical (Manitoba for this run): the owner signs in with a known password (two-step
// sign-in is set up on first sign-in); an electrician is added.
const tg = (await superDb.query("SELECT id FROM tenants WHERE name = 'TG Electrical'")).rows[0].id;
await superDb.query("UPDATE tenants SET province = 'MB' WHERE id = $1", [tg]).catch(() => {});
await superDb.query("INSERT INTO employees (tenant_id, id, data, created_by, updated_by) VALUES ($1, 'emp-sam', $2, 'system:e2e', 'system:e2e')",
  [tg, { name: 'Sam Sparks', role: 'electrician', active: true, color: '#7a3fb0', email: '', phone: '', rateCents: 4200 }]);
const people = {};
{
  const password = `pw-${randomBytes(10).toString('hex')}`;
  await superDb.query('UPDATE users SET password_hash = $2, password_changed_at = now() WHERE email = $1', ['owner@tgelectrical.test', await hashSecret(password)]);
  people.owner = { email: 'owner@tgelectrical.test', password };
  const email = 'sam@tgelectrical.test';
  const pw2 = `pw-${randomBytes(10).toString('hex')}`;
  const u = await superDb.query('INSERT INTO users (email, display_name, password_hash, password_changed_at) VALUES ($1, $2, $3, now()) RETURNING id', [email, 'Sam Sparks', await hashSecret(pw2)]);
  await superDb.query('INSERT INTO memberships (tenant_id, user_id, role, employee_id) VALUES ($1, $2, $3, $4)', [tg, u.rows[0].id, 'electrician', 'emp-sam']);
  people.sam = { email, password: pw2, emp: 'emp-sam' };
}
log('seeded TG Electrical with an owner and an electrician');

const mailDir = join(SCRATCH, 'mail');
mkdirSync(mailDir, { recursive: true });
const records = createRecords({ validator: createValidator() });
const store = createMailStore({ mailDir, appEnv: 'local' });

const apiPort = await freePort();
const webPort = await freePort();
const ORIGIN = `http://localhost:${webPort}`;
const config = readConfig({ APP_ENV: 'local', PUBLIC_ORIGIN: ORIGIN, DATABASE_URL: dbUrl('fishtape_app', roles.app_password), RATE_LIMIT: 'off', LOG_LEVEL: 'warn', PORT: String(apiPort) });
config.mail = { mailDir };
let api = null;
async function apiUp() { api = await buildApp({ config, db }); await api.listen({ port: apiPort, host: '127.0.0.1' }); log('API up'); }
await apiUp();
// The worker's part: read what came in. Keeps going until the run ends.
let working = true, reading = true;
const worker = (async () => {
  while (working) {
    if (reading) for (const r of (await superDb.query("SELECT id, tenant_id FROM supplier_emails WHERE status = 'received'")).rows) await importSupplierEmail(db, records, store, { tenantId: r.tenant_id, id: r.id }).catch((e) => log('worker', e.message));
    await new Promise((r) => setTimeout(r, 150));
  }
})();
// The page policy the app has in production, minus the https upgrade (this runs on http).
const CSP = /Content-Security-Policy "([^"]+)"/.exec(readFileSync(join(WT, 'deploy/production/nginx/security-headers.conf'), 'utf8'))[1].replace(/;\s*upgrade-insecure-requests/, '');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.md': 'text/markdown; charset=utf-8' };
let slowFiling = 0; // ms to hold back the answer to "file this invoice"
const web = createServer((rq, rs) => {
  const url = new URL(rq.url, ORIGIN);
  if (url.pathname.startsWith('/api/')) {
    const up = httpRequest({ host: '127.0.0.1', port: apiPort, method: rq.method, path: rq.url, headers: { ...rq.headers, 'x-forwarded-for': '127.0.0.1' } }, (r) => { setTimeout(() => { rs.writeHead(r.statusCode, r.headers); r.pipe(rs); }, /\/supplier-invoices\/[^/]+\/file$/.test(url.pathname) ? slowFiling : 0); });
    up.on('error', () => { if (!rs.headersSent) { rs.writeHead(502, { 'content-type': 'text/html' }); rs.end('<h1>502 Bad Gateway</h1>'); } });
    rq.pipe(up);
    return;
  }
  const top = url.pathname.startsWith('/hq/') ? WT : APPDIR; // HQ is its own site in production, with the app's files beside it
  let p = normalize(join(top, decodeURIComponent(url.pathname)));
  if (!p.startsWith(resolvePath(top))) { rs.writeHead(403); rs.end(); return; }
  if (existsSync(p) && statSync(p).isDirectory()) p = join(p, 'index.html');
  if (!existsSync(p)) { rs.writeHead(404, { 'content-type': 'text/plain' }); rs.end('not found'); return; }
  rs.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream', 'cache-control': 'no-cache', 'content-security-policy': CSP });
  rs.end(readFileSync(p));
});
await new Promise((r) => web.listen(webPort, '127.0.0.1', r));

// ---------- Chrome over CDP: one browser, two contexts ----------
const cdpPort = await freePort();
const profile = join(SCRATCH, `chrome-${Date.now()}`);
mkdirSync(profile, { recursive: true });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${cdpPort}`, '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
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
  if (msg.id && waiting.has(msg.id)) { const { res, rej } = waiting.get(msg.id); waiting.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
  else for (const fn of listeners) fn(msg);
};
const browserSend = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; waiting.set(id, { res, rej }); ws.send(J({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });

async function openPage(name, { width, height, mobile, touch = mobile }) {
  const { browserContextId } = await browserSend('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await browserSend('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await browserSend('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p) => browserSend(m, p, sessionId);
  const consoleLines = [];
  const chooser = [];
  listeners.add((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.consoleAPICalled') consoleLines.push(`[${msg.params.type}] ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    else if (msg.method === 'Runtime.exceptionThrown') consoleLines.push(`[exception] ${msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text}`);
    else if (msg.method === 'Log.entryAdded') consoleLines.push(`[log:${msg.params.entry.level}] ${msg.params.entry.text} ${msg.params.entry.url || ''}`.trim());
    else if (msg.method === 'Page.fileChooserOpened') chooser.push(msg.params);
  });
  for (const m of ['Runtime.enable', 'Page.enable', 'Log.enable', 'DOM.enable']) await send(m);
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (touch) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const downloads = join(SCRATCH, `downloads-${name}`);
  mkdirSync(downloads, { recursive: true });
  await browserSend('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, browserContextId });
  // userGesture: a tap in the real app; needed where the page opens the camera (file input).
  const evaluate = async (expression, { gesture = false } = {}) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: gesture });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expression, what, ms = 10000) => {
    const end = Date.now() + ms * SLOW;
    let last;
    while (Date.now() < end) {
      try { const v = await evaluate(expression); if (v) return v; } catch (e) { last = e.message; }
      await sleep(150);
    }
    throw new Error(`${name}: timed out waiting for ${what}${last ? ` (${last.split('\n')[0]})` : ''}`);
  };
  return {
    name, send, evaluate, waitFor, consoleLines, chooser, downloads,
    async goto(path) { await send('Page.navigate', { url: ORIGIN + path }); await sleep(300); await waitFor(`document.readyState === "complete" && location.href.startsWith(${J(ORIGIN)})`, 'load'); },
    fill: (sel, val, scope = 'document') => evaluate(`(() => { const roots = [...${scope}.querySelectorAll(${J(sel)})]; const el = roots.at(-1); if (!el) throw new Error('missing ' + ${J(sel)}); el.focus(); if (el.type === 'checkbox') el.checked = ${J(Boolean(val))}; else el.value = ${J(String(val))}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    click: (text, within = 'body') => evaluate(`(() => { const root = [...document.querySelectorAll(${J(within)})].at(-1); const el = root && [...root.querySelectorAll('button, a, [role=button], [role=tab]')].find((b) => (b.textContent.trim() === ${J(text)} || b.getAttribute('aria-label') === ${J(text)}) && !b.disabled && b.getClientRects().length); if (!el) throw new Error('no button: ' + ${J(text)} + ' in ' + ${J(within)}); el.click(); return true; })()`),
    text: () => evaluate('document.body.innerText'),
    async shot(file) { try { await evaluate('document.querySelectorAll(".toast").forEach((t) => t.remove()); Promise.race([Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 700))]).then(() => true)'); const { data } = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SCRATCH, `${file}.png`), Buffer.from(data, 'base64')); } catch { /* ignore */ } },
    async mouse(type, x, y) { await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'mouse' }); },
    async touch(type, x, y) { await send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] }); },
  };
}

async function step(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? '' });
    log('PASS', name, detail ?? '');
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, detail: e.message });
    log('FAIL', name, e.message);
    for (const p of pages) await p.shot(`fail-${results.length}-${p.name}`);
    throw e;
  }
}

async function signIn(p, who) {
  await p.goto('/');
  await p.waitFor('!!document.querySelector(".gate input[name=email]")', 'sign-in form');
  await p.evaluate('localStorage.setItem("ft.units", "metric"); true');
  await p.fill('input[name=email]', who.email);
  await p.fill('input[name=password]', who.password);
  await p.click('Sign in', '.gate');
  await p.waitFor('!!document.querySelector(".rail") && !!window.kelbe?.sync', 'the app shell');
  await p.waitFor('kelbe.sync.status().state === "synced" && kelbe.sync.status().pulledOnce', 'first sync', 30000);
}
const synced = (p) => p.waitFor('kelbe.sync.syncNow().then(() => kelbe.sync.status().waiting === 0 && kelbe.sync.status().state === "synced")', 'synced', 30000);
// One code per 30 s step (the server refuses a step twice); never more than one step ahead.
function totp(secret) {
  let lastStep = 0;
  return async () => {
    lastStep = Math.max(lastStep + 1, Math.floor(Date.now() / 30000) - 1);
    while (lastStep > Math.floor(Date.now() / 30000) + 1) await sleep(1000);
    return generate({ secret, epoch: lastStep * 30 });
  };
}

async function signInOwner(p, who) {
  await p.goto('/');
  await p.waitFor('!!document.querySelector(".gate input[name=email]")', 'sign-in form');
  await p.evaluate('localStorage.setItem("ft.units", "metric"); true');
  await p.fill('input[name=email]', who.email);
  await p.fill('input[name=password]', who.password);
  await p.click('Sign in', '.gate');
  await p.waitFor('!!document.querySelector(".secret")', 'MFA enrolment key');
  const secret = (await p.evaluate('document.querySelector(".secret").textContent')).replace(/\s+/g, '');
  who.totp = totp(secret);
  await p.fill('.gate input.code-input', await who.totp());
  await p.click('Turn on two-step sign-in', '.gate');
  await p.waitFor('document.querySelectorAll(".codes li").length === 10', 'recovery codes');
  await p.evaluate('document.querySelector(".gate input[type=checkbox]").click(); true');
  await p.click('Continue', '.gate');
  await p.waitFor('!!document.querySelector(".rail") && !!window.kelbe?.sync', 'the app shell');
  await p.waitFor('kelbe.sync.status().state === "synced" && kelbe.sync.status().pulledOnce', 'first sync', 30000);
}

const pages = [];
let exitCode = 0;
const railHas = (p, id) => p.evaluate(`!!document.querySelector('.rail [data-mod="${id}"]')`);
const toggleSwitch = (p, id) => p.evaluate(`(() => { const i = document.querySelector('[data-switch="${id}"] input.switch'); if (!i) throw new Error('no switch ${id}'); i.click(); return i.checked; })()`);
const serverSettings = async () => (await superDb.query("SELECT data FROM settings WHERE tenant_id = $1 AND id = 'settings' AND deleted_at IS NULL", [tg])).rows[0]?.data || null;
const row = async (sql, args = []) => (await superDb.query(sql, args)).rows;
const FILES = join(SCRATCH, 'files');
mkdirSync(FILES, { recursive: true });
const put = (name, bytes) => { const p = join(FILES, name); writeFileSync(p, bytes); return p; };
const xlsx = (rows) => buildXlsx({ sheets: [{ name: 'Sheet1', rows: rows.map((r) => ({ cells: r.map((v) => (v === '' ? null : { v })) })) }] });
/** One supplier's invoice with the headings they use. */
const westburne = (number, date, po, lines) => invoicePdf({
  top: [[['WESTBURNE', 40, false, 14]], [[`Invoice Number: ${number}`, 360]], [[`Invoice Date: ${date}`, 360], [`Customer PO: ${po}`, 40]]],
  cols: [{ head: 'PRODUCT', x: 40 }, { head: 'DESCRIPTION', x: 125 }, { head: 'QTY', x: 395, right: true }, { head: 'PRICE', x: 480, right: true }, { head: 'PER', x: 490 }, { head: 'AMOUNT', x: 575, right: true }],
  rows: lines.map(([p, d, q, price, per, amt]) => [p, d, String(q), price, per, amt.toFixed(2)]),
  bottom: (() => { const s = lines.reduce((a, l) => a + l[5], 0), g = Math.round(s * 5) / 100; return [[['SUBTOTAL', 480, true], [s.toFixed(2), 575, true]], [['GST 5%', 480, true], [g.toFixed(2), 575, true]], [['TOTAL DUE', 480, true], [(s + g).toFixed(2), 575, true]]]; })(),
});
const A = put('Westburne 7704512.pdf', INVOICES.westburneStyle.pdf());
const B = put('Anixter ANX-551029.pdf', INVOICES.anixterStyle.pdf());
const C = put('counter 88213.pdf', INVOICES.counterStyle.pdf());
const D = put('Westburne 7709001.pdf', westburne('7709001', '2026-12-10', 'J-9001', [['QO120', 'BREAKER 1P 20A 120/240V PLUG ON', 10, '14.90', 'E', 149], ['EMT050', 'CONDUIT EMT 1/2 IN X 10 FT', 100, '66.00', 'C', 66]]));
const ODD = put('odd headings.csv', 'Our code,What it is,How many,Each,Line\nQO120,BREAKER 1P 20A,4,13.00,52.00\nBX-9,BOX 4 SQ DEEP,10,2.50,25.00\n');
const SCAN = put('photo of invoice.pdf', scanPdf());
const HISTORY = put('EECOL purchases.xlsx', xlsx([['Purchase history'], ['Invoice Date', 'Invoice #', 'Supplier', 'Part Number', 'Description', 'Qty', 'UOM', 'Unit Price', 'Extended'],
  ...[['2025-02-03', 'E100', 11.2], ['2025-05-20', 'E140', 11.2], ['2025-09-11', 'E201', 11.95], ['2026-02-17', 'E260', 12.4], ['2026-06-30', 'E333', 12.4]].map(([d, n, p]) => [d, n, 'EECOL Electric', 'QO120', 'BREAKER 1P 20A 120/240V PLUG ON', 10, 'EA', p, p * 10]),
  ...[['2025-03-14', 'E111', 10.5], ['2026-03-02', 'E270', 11.1]].map(([d, n, p]) => [d, n, 'EECOL Electric', 'NMD14-2', 'NMD90 14/2 WHITE', 5, 'EA', p, p * 5])]));

const main = (p) => p.evaluate('document.querySelector("main").innerText');
const has = (p, re, what, ms) => p.waitFor(`new RegExp(${J(re.source)}, 'i').test(document.querySelector("main")?.innerText || "")`, what || String(re), ms);
const sheetHas = (p, re, what) => p.waitFor(`new RegExp(${J(re.source)}, 'i').test([...document.querySelectorAll(".sheet, .dialog")].at(-1)?.innerText || "")`, what || String(re));
/** Click the first visible button, link or row whose text has `text`. */
const tap = (p, text, within = 'main') => p.evaluate(`(() => { const root = [...document.querySelectorAll(${J(within)})].at(-1); const el = [...(root?.querySelectorAll('button, a, [role=button], [role=radio]') || [])].find((b) => (b.innerText || b.getAttribute('aria-label') || '').includes(${J(text)}) && !b.disabled && b.getClientRects().length); if (!el) throw new Error('nothing to tap: ' + ${J(text)} + ' in ' + ${J(within)} + ': ' + (root?.innerText || '').slice(0, 300)); el.click(); return true; })()`, { gesture: true });
const TOP = '.sheet, .dialog';
async function choose(p, button, files, within = 'main') {
  p.chooser.length = 0;
  await tap(p, button, within);
  for (let i = 0; i < 50 && !p.chooser.length; i++) await sleep(100);
  if (!p.chooser.length) throw new Error('no file chooser opened');
  await p.send('DOM.setFileInputFiles', { files, backendNodeId: p.chooser[0].backendNodeId });
}
const gone = (p) => p.waitFor('!document.querySelector(".sheet, .dialog")', 'the sheet closed');
const go = async (p, hash) => { await p.evaluate(`location.hash = ${J(hash)}; true`); await sleep(350); };
const openWaiting = async (p, name) => { await go(p, '#/parts'); await p.waitFor(`[...document.querySelectorAll('[data-invoice]')].some((r) => r.innerText.includes(${J(name)}))`, `${name} on the list`); await p.evaluate(`[...document.querySelectorAll('[data-invoice]')].find((r) => r.innerText.includes(${J(name)})).click(); true`); await p.waitFor('!!document.querySelector(".pt-review .pt-details, .pt-review .status-card")', 'the invoice'); await sleep(300); };
const pickRow = (p, id) => p.evaluate(`(() => { const r = [...document.querySelectorAll('[data-pick="${id}"]')].at(-1); if (!r) throw new Error('no choice ${id}'); r.click(); return true; })()`);
const bills = () => row("SELECT id, data FROM bills WHERE tenant_id = $1 AND deleted_at IS NULL AND data->'source' ? 'supplierEmailId'", [tg]);
const noOverflow = async (p, what) => { const o = await p.evaluate(`(() => { const w = document.documentElement.clientWidth; const bad = [...document.querySelectorAll('main *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > w + 1 && !e.closest('.pt-sheet-wrap, .pt-paper-body, .tabs, .ios-swipe-actions, .segmented') && getComputedStyle(e).position !== 'fixed'; }); return bad.slice(0, 3).map((e) => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right)); })()`); if (o.length) throw new Error(`${what} is wider than the screen: ${o.join('; ')}`); };

try {
  await superDb.query("UPDATE tenants SET plan = 'starter' WHERE id = $1", [tg]);
  for (const [id, number, title] of [['job-a', 'J-9001', 'Shop lighting'], ['job-b', 'J-9002', 'Barn service']]) await superDb.query("INSERT INTO jobs (tenant_id, id, data, created_by, updated_by) VALUES ($1, $2, $3, 'system:e2e', 'system:e2e')", [tg, id, { number, title, status: 'in-progress', address: '12 Sample Rd' }]);
  const own = await openPage('owner', { width: 1440, height: 900, mobile: false });
  const sam = await openPage('sam-phone', { width: 390, height: 844, mobile: true });
  pages.push(own, sam);

  if (PART === 'invoices' || PART === 'all') {
  await step('owner on the lowest plan has Parts & prices', async () => {
    await signInOwner(own, people.owner);
    await synced(own);
    if (!(await railHas(own, 'parts'))) throw new Error('not in the rail');
    await go(own, '#/parts');
    await has(own, /Drop supplier invoices here/, 'the drop zone');
    await has(own, /Nothing to check/, 'the empty list');
    await own.shot('01-empty');
  });

  await step('four files from four suppliers go in at once and are read', async () => {
    await choose(own, 'Choose files', [A, B, C, ODD]);
    await own.waitFor('document.querySelectorAll("[data-invoice]").length === 4 && !/Reading/.test(document.querySelector("[data-inbox]").innerText)', 'four read', 30000);
    const t = await main(own);
    for (const w of ['7704512', '654.73', 'ANX-551029', '985.94', '88213', '343.62']) if (!t.includes(w)) throw new Error(`missing ${w}: ${t.slice(0, 900)}`);
    await own.shot('02-inbox');
  });

  await step('the same file again is refused as already there', async () => {
    await choose(own, 'Choose files', [A]);
    await has(own, /Already on the list/, 'already on the list');
    await tap(own, 'Clear');
  });

  await step('one invoice: the page beside the lines, a line on another job, one split, one added to the price book', async () => {
    await openWaiting(own, '7704512');
    await own.waitFor('!!document.querySelector(".pt-paper canvas")', 'the PDF drawn');
    await has(own, /Ready to file/, 'ready');
    await own.shot('03-review');
    await own.evaluate('document.querySelector(\'[data-fact="job"]\').click(); true');
    await pickRow(own, 'job-a');
    await own.waitFor('/J-9001/.test(document.querySelector(\'[data-fact="job"]\').innerText)', 'the job');
    await own.evaluate('document.querySelector(\'[data-line-job="1"]\').click(); true');
    await pickRow(own, 'job-b');
    await own.waitFor('/J-9002/.test(document.querySelector(\'[data-line-job="1"]\').innerText)', 'the line on its own job');
    // Split the breakers 8 and 4.
    await own.evaluate('document.querySelector(".pt-line-top").click(); true');
    await sheetHas(own, /Split across jobs/);
    await tap(own, 'Split across jobs', TOP);
    await sheetHas(own, /All 12 placed/);
    await own.fill('.pt-share:nth-child(1) input, .pt-share input[aria-label="Quantity 1"]', 8);
    await own.fill('.pt-share input[aria-label="Quantity 2"]', 4);
    await own.evaluate('[...document.querySelectorAll(".pt-share .pt-chip")].at(-1).click(); true');
    await pickRow(own, 'job-b');
    await sheetHas(own, /All 12 placed/);
    await sheetHas(own, /J-9001/, 'the first share is on the invoice’s job');
    await own.shot('04-split');
    await own.click('Split', TOP);
    await own.waitFor('document.querySelectorAll(".pt-line").length === 4', 'four lines');
    await own.evaluate('document.querySelector(\'[data-line-item="0"]\').click(); true');
    await own.waitFor('!!document.querySelector(\'[data-pick="__new"]\')', 'item choices');
    await pickRow(own, '__new');
    await sheetHas(own, /Add to price book/);
    await own.shot('05-add-item');
    await own.click('Add', TOP);
    await own.waitFor('/QO120/.test(document.querySelector(\'[data-line-item="0"]\').innerText) && /QO120/.test(document.querySelector(\'[data-line-item="1"]\').innerText)', 'both halves linked');
    await own.waitFor('document.querySelector(".pt-saved").textContent === "Saved"', 'saved');
    await own.shot('06-review-done');
    // A slow answer, a second tap, and off to another screen meanwhile: filed once, and nobody is pulled back.
    slowFiling = 1200;
    await tap(own, 'File invoice'); await tap(own, 'File invoice');
    for (let i = 0; i < 60 && !(await bills()).length; i++) await sleep(150);
    await go(own, '#/parts/prices');
    await own.waitFor('[...document.querySelectorAll("*")].some((e) => e.childElementCount === 0 && /^Filed/.test(e.textContent))', 'the word that it is filed');
    await sleep(400); slowFiling = 0;
    if (await own.evaluate('location.hash') !== '#/parts/prices') throw new Error('filing pulled the person off the screen they had opened');
    if ((await bills()).length !== 1) throw new Error('two taps filed it twice');
    const [b] = await bills();
    const l = b.data.lines.map((x) => [x.partNo, x.qty, x.amountCents, x.jobId || null]);
    if (J(l) !== J([['QO120', 8, 10480, null], ['QO120', 4, 5240, 'job-b'], ['NMD14/2150', 300, 36375, 'job-b'], ['EMT050', 150, 10260, null]]) || b.data.jobId !== 'job-a' || b.data.totalCents !== 65473) throw new Error(J({ l, job: b.data.jobId, t: b.data.totalCents }));
    return 'filed to the cent, on two jobs';
  });

  await step('headings nobody could read: say which column is which, once', async () => {
    await openWaiting(own, 'odd headings');
    await has(own, /Match the columns|Which column|Needs a look/i, 'needs a look');
    await own.shot('07-needs-look');
    if (await own.evaluate('!![...document.querySelectorAll("main button")].find((b) => b.innerText.includes("Match the columns"))')) await tap(own, "Match the columns");
    else { await tap(own, 'More'); await sheetHas(own, /Which column/); await tap(own, 'Which column is which', TOP); }
    await sheetHas(own, /Which column is which/);
    for (const [name, role] of [['Our code', 'partNo'], ['What it is', 'description'], ['How many', 'qty'], ['Each', 'price'], ['Line', 'amount']]) await own.fill(`select[aria-label="${name} is"]`, role);
    await own.shot('08-columns');
    await tap(own, 'Read it again', TOP);
    await own.waitFor('document.querySelectorAll(".pt-line").length === 2', 'two lines');
    await has(own, /BOX 4 SQ DEEP/, 'the description');
    await go(own, '#/parts/setup');
    await has(own, /Remembered layouts \(1\)/i, 'remembered');
  });

  await step('file the ones that add up together', async () => {
    await choose2();
    async function choose2() { await go(own, '#/parts'); await choose(own, 'Choose files', [D]); }
    await own.waitFor('[...document.querySelectorAll("[data-invoice]")].some((r) => /7709001/.test(r.innerText) && /Ready/.test(r.innerText))', 'the new one ready', 20000);
    await own.shot('09-ready');
    await tap(own, 'File all');
    await sheetHas(own, /J-9001/, 'the PO named the job');
    await own.shot('10-file-all');
    await tap(own, 'File ', '.sheet-foot');
    for (let i = 0; i < 80 && (await bills()).length < 3; i++) await sleep(150);
    const all = await bills();
    const d = all.find((b) => b.data.number === '7709001');
    if (!d || d.data.jobId !== 'job-a') throw new Error(`the PO did not put it on its job: ${J(d?.data)}`);
    return `${all.length} bills`;
  });

  await step('past purchases from a spreadsheet, and undo', async () => {
    await go(own, '#/parts/import');
    await choose(own, 'Choose file', [HISTORY]);
    await has(own, /EECOL Electric/, 'the supplier');
    await own.shot('11-import');
    await tap(own, 'Bring in 7 purchases');
    await own.waitFor('location.hash === "#/parts/overview"', 'the overview');
    await synced(own);
    const n = await row("SELECT count(*)::int AS n FROM price_history WHERE tenant_id = $1 AND deleted_at IS NULL", [tg]);
    if (n[0].n !== 1) throw new Error(J(n));
    await go(own, '#/parts/import');
    await choose(own, 'Choose file', [HISTORY]);
    await has(own, /Already brought in/, 'nothing twice');
  });

  let itemKey = null;
  await step('prices: search, the part page, its chart, every purchase', async () => {
    await go(own, '#/parts/prices');
    await has(own, /BREAKER 1P 20A/, 'the breaker');
    await own.shot('12-prices');
    await own.fill('main input[type=search]', 'qo 120');
    await own.waitFor('document.querySelectorAll("[data-part]").length >= 1 && [...document.querySelectorAll("[data-part]")].every((r) => /BREAKER/.test(r.innerText))', 'only breakers');
    itemKey = await own.evaluate('[...document.querySelectorAll("[data-part]")].find((r) => r.dataset.part.startsWith("item:")).dataset.part');
    await own.evaluate(`[...document.querySelectorAll("[data-part]")].find((r) => r.dataset.part === ${J(itemKey)}).click(); true`);
    await has(own, /\$14\.90/, 'the last price');
    await has(own, /\$13\.10/, 'the one before');
    // EECOL calls it the same number: join it.
    await own.waitFor('!!document.querySelector("[data-chart] svg .apexcharts-series path")', 'the chart');
    await sleep(500);
    await own.shot('13-part');
    const t = await main(own);
    if (!/Every purchase/i.test(t) || !/7709001/.test(t)) throw new Error(t.slice(0, 1200));
    return `${itemKey}`;
  });

  await step('changes and savings', async () => {
    await go(own, '#/parts/changes');
    await has(own, /Went up \(/i, 'what went up');
    await own.shot('14-changes');
  });

  await step('a job: total cost, parts and prices, invoices, print', async () => {
    await go(own, '#/parts/jobs');
    await own.waitFor('!!document.querySelector(\'[data-parts-job="job-b"]\')', 'the job');
    await own.shot('15-jobs');
    await own.evaluate('document.querySelector(\'[data-parts-job="job-b"]\').click(); true');
    await has(own, /Parts used/i, 'the breakdown');
    const t = await main(own);
    // 4 breakers $52.40 + the cable $363.75 = $416.15, and that share of the $31.18 GST.
    for (const w of ['$416.15', '$20.81', '$436.96', '7704512']) if (!t.includes(w)) throw new Error(`missing ${w}: ${t.slice(0, 1000)}`);
    await own.shot('16-job');
    // On paper the page is the report, in dark ink even from dark mode, with or without the Print button.
    const dark = await own.evaluate('document.documentElement.dataset.theme || ""');
    await own.evaluate('document.documentElement.dataset.theme = "dark"; true');
    await own.waitFor('/Total cost/.test(document.querySelector(".pt-report")?.textContent || "")', 'the report');
    await own.send('Emulation.setEmulatedMedia', { media: 'print' });
    const paper = await own.evaluate(`(() => { const r = document.querySelector('.pt-report'); const lum = (el) => { const [a, b, c] = getComputedStyle(el).color.match(/[\\d.]+/g).map(Number); return 0.2126 * a + 0.7152 * b + 0.0722 * c; };
      const texts = [...r.querySelectorAll('h1, h2, th, td, span, small, strong, p')].filter((e) => e.textContent.trim() && !e.querySelector('*')); return { seen: r.getClientRects().length > 0, screen: document.querySelector('.pt-job').getClientRects().length, rail: document.querySelector('.rail')?.getClientRects().length || 0, light: texts.filter((e) => lum(e) > 130).map((e) => e.textContent).slice(0, 5), text: r.innerText }; })()`);
    const pdf = await own.send('Page.printToPDF', { printBackground: true, paperWidth: 8.5, paperHeight: 11 });
    writeFileSync(join(SCRATCH, '16-report.pdf'), Buffer.from(pdf.data, 'base64'));
    await own.send('Emulation.setEmulatedMedia', { media: '' });
    await own.evaluate(`document.documentElement.dataset.theme = ${J(dark)}; if (!${J(dark)}) delete document.documentElement.dataset.theme; true`);
    if (!paper.seen || paper.screen || paper.rail || paper.light.length) throw new Error(`on paper: ${J({ ...paper, text: undefined })}`);
    for (const w of ['Project cost report', 'J-9002', 'How it adds up', 'By supplier', '$416.15', '$20.81', '$436.96', '7704512', 'Invoices (1)']) if (!paper.text.includes(w)) throw new Error(`the report is missing ${w}: ${paper.text.slice(0, 1500)}`);
    await own.evaluate('window.print = () => { window.__printed = document.querySelector(".pt-report")?.textContent; }; true');
    await tap(own, 'Print');
    await own.waitFor('/Total cost/.test(window.__printed || "")', 'the printed page');
  });

  await step('a scan: connect Claude, have it read, check what it says', async () => {
    const answer = { is_invoice: true, supplier: 'Nedco', branch: null, account_number: null, invoice_number: 'N-5501', order_number: null, po: null, job_reference: null, invoice_date: '2026-12-12', is_credit: false, is_paid: false,
      lines: [{ part_number: 'QO120', manufacturer_number: null, description: 'BREAKER 1P 20A', quantity: 5, unit: 'EA', price: 12.8, price_per: 1, discount_percent: null, amount: 64 }], subtotal: 64, charges: [], taxes: [{ kind: 'GST', amount: 3.2 }], total: 67.2 };
    let sentToAi = 0;
    setAnthropicClientFactory(() => ({ models: { list: async () => ({ data: [] }) }, beta: { messages: { stream: () => ({ finalMessage: async () => { sentToAi++; return { stop_reason: 'end_turn', model: 'claude-opus-5-6', content: [{ type: 'text', text: J(answer) }], usage: { input_tokens: 2000, output_tokens: 300 } }; } }) } } }));
    // The key check would call Anthropic: a stand-in says yes.
    (await mod('src/integrations/http.js')).setFetch(async () => new Response(J({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await go(own, '#/parts');
    await choose(own, 'Choose files', [SCAN]);
    await openWaiting(own, 'photo of invoice');
    await has(own, /Read with AI/, 'the offer');
    await own.shot('17-scan');
    await tap(own, 'Read with AI');
    await sheetHas(own, /Whose AI should read it/);
    await own.shot('18-ai');
    await tap(own, 'Claude', TOP);
    await sheetHas(own, /Connect Claude/);
    await own.shot('19-ai-key');
    await own.fill('.sheet input[name=key]', `sk-ant-api03-${randomBytes(16).toString('hex')}`);
    await own.click('Connect', TOP);
    await own.waitFor('!!document.querySelector("[data-ai-ask=anthropic]")', 'asked before anything is sent', 15000); await sleep(400); await own.shot('19-ai-allow');
    if (sentToAi) throw new Error('sent before it was allowed');
    await own.click('Allow', '.dialog');
    await has(own, /N-5501|Reading/i, 'read or reading', 30000);
    await own.waitFor('document.querySelectorAll(".pt-line").length === 1', 'its line', 20000);
    await has(own, /Down|since/i, 'the price against last time');
    await own.shot('20-scan-read');
  });

  await step('setup: a key for the Windows helper, shown once', async () => {
    await go(own, '#/parts/setup');
    await has(own, /Windows helper/, 'setup');
    await own.shot('21-setup');
    await tap(own, 'Windows helper');
    await sheetHas(own, /Name this computer/);
    await own.click('Make a key', TOP);
    await own.waitFor('/^ftf_/.test(document.querySelector("[data-folder-key]")?.textContent || "")', 'the key');
    const key = await own.evaluate('document.querySelector("[data-folder-key]").textContent');
    await own.shot('22-helper');
    writeFileSync(join(SCRATCH, 'folder-script.ps1'), await own.evaluate('import("./js/lib/parts-folder.js").then((m) => m.folderScript(location.origin))'));
    // Run the real script against this server, with its files in the scratch folder and no scheduled task.
    const home = join(SCRATCH, 'helper'), watched = join(SCRATCH, 'watched');
    mkdirSync(home, { recursive: true }); mkdirSync(watched, { recursive: true });
    writeFileSync(join(watched, 'Prairie é PW-9001.pdf'), INVOICES.longInvoice.pdf());
    writeFileSync(join(watched, 'notes.docx'), 'no');
    const old = new Date(Date.now() - 60_000);
    (await import('node:fs')).utimesSync(join(watched, 'Prairie é PW-9001.pdf'), old, old);
    const ps = (args) => new Promise((res) => { const c = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; }); c.on('exit', () => res(out)); });
    const said = await ps(['-Command', `$k = ConvertTo-SecureString '${key}' -AsPlainText -Force | ConvertFrom-SecureString; @{ folder = '${watched}'; key = $k } | ConvertTo-Json | Set-Content -LiteralPath '${join(home, 'invoice-folder.json')}' -Encoding UTF8`]);
    const run = await ps(['-File', join(SCRATCH, 'folder-script.ps1'), '-Run', '-Home2', home]);
    const text = existsSync(join(home, 'invoice-folder.log')) ? readFileSync(join(home, 'invoice-folder.log'), 'utf8') : '';
    if (!/Sent: Prairie/.test(text)) throw new Error(`helper: ${said} ${run} ${text}`);
    await ps(['-File', join(SCRATCH, 'folder-script.ps1'), '-Run', '-Home2', home]);
    if ((readFileSync(join(home, 'invoice-folder.log'), 'utf8').match(/Sent:/g) || []).length !== 1) throw new Error('the helper sent it twice');
    const [r] = await row("SELECT source, subject FROM supplier_emails WHERE tenant_id = $1 AND source = 'folder'", [tg]);
    if (!r || !/Prairie é PW-9001/.test(r.subject)) throw new Error(J(r));
    await own.click('Close', TOP);
    return 'the Windows script sent one invoice, once';
  });

  await step('a job for each item: the setting, ticking several, one job again, and a PO seen before', async () => {
    const PO = 'Sam-12/11/2026 08:15:02', drill = ['BIT-6', 'DRILL BIT 6 IN', 2, '9.00', 'E', 18], box = ['BOX-1', 'DEVICE BOX', 10, '2.10', 'E', 21], strap = ['STR-50', 'STRAP 1/2 IN', 100, '20.00', 'C', 20];
    const jobOf = async (number) => (await bills()).find((b) => b.data.number === number)?.data;
    await go(own, '#/parts/setup');
    await own.evaluate('document.querySelector("[data-setting=jobPerItem] input").click(); true'); await synced(own);
    if ((await serverSettings())?.parts?.jobPerItem !== true) throw new Error('the setting did not reach the server');
    await own.evaluate('document.querySelector("[data-setting=jobPerItem]").scrollIntoView({ block: "center" }); true'); await sleep(200); await own.shot('23-setting');
    await go(own, '#/parts');
    await choose(own, 'Choose files', [put('Westburne 7711001.pdf', westburne('7711001', '2026-12-11', PO, [drill, box, strap]))]);
    await openWaiting(own, '7711001');
    await own.waitFor('document.querySelectorAll(".pt-line-job").length === 3', 'a job button on every item'); await sleep(400);
    const top = await own.evaluate('Math.round(document.querySelector(".pt-line-job").getBoundingClientRect().top)');
    await own.shot('24-per-item');
    if (top > 900) throw new Error(`the first job button is below the screen: ${top}`);
    await own.evaluate('document.querySelectorAll(".pt-tick input")[0].click(); document.querySelectorAll(".pt-tick input")[2].click(); true');
    await tap(own, 'Put 2 items on a job'); await pickRow(own, 'job-a');
    await own.waitFor('document.querySelectorAll(".pt-line-job.is-set").length === 2', 'two on the job');
    await own.evaluate('document.querySelector(\'[data-line-job="1"]\').click(); true'); await pickRow(own, 'job-b');
    await own.waitFor('document.querySelectorAll("[data-job-share]").length === 2 && /38\\.00/.test(document.querySelector(\'[data-job-share="job-a"]\').innerText) && /21\\.00/.test(document.querySelector(\'[data-job-share="job-b"]\').innerText)', 'what each job gets');
    await own.shot('25-per-item-done');
    // Back to one job asks which; closing the question changes nothing.
    await tap(own, 'One job', '.pt-jobs-seg'); await sheetHas(own, /Which job gets every item/); await own.click('Close', TOP); await sleep(300);
    if (await own.evaluate('document.querySelectorAll(".pt-line-job.is-set").length') !== 3) throw new Error('closing the question lost the jobs');
    await tap(own, 'One job', '.pt-jobs-seg'); await sheetHas(own, /Which job gets every item/); await pickRow(own, 'job-b');
    await own.waitFor('!document.querySelector(".pt-line-job") && /J-9002/.test(document.querySelector(\'[data-fact="job"]\').innerText)', 'one job for all');
    await own.shot('26-one-job');
    await own.waitFor('document.querySelector(".pt-saved").textContent === "Saved"', 'saved');
    await tap(own, 'File invoice');
    for (let i = 0; i < 80 && !(await jobOf('7711001')); i++) await sleep(150);
    const one = await jobOf('7711001');
    if (one.jobId !== 'job-b' || one.lines.some((l) => l.jobId)) throw new Error(J(one));
    // Another invoice with the same PO, which names no job: it follows the first.
    await sleep(600); await synced(own); await go(own, '#/parts');
    await choose(own, 'Choose files', [put('Westburne 7711002.pdf', westburne('7711002', '2026-12-12', PO, [drill, box]))]);
    await openWaiting(own, '7711002');
    await own.waitFor('/J-9002/.test(document.querySelector(\'[data-fact="job"]\').innerText)', 'the job of the last invoice with that PO');
    await tap(own, 'One job', '.pt-jobs-seg'); await has(own, /Same PO as invoice 7711001/, 'why'); await own.shot('27-same-po');
    await tap(own, 'File invoice');
    for (let i = 0; i < 80 && !(await jobOf('7711002')); i++) await sleep(150);
    // After filing: tick both, move them, then one back.
    const id = (await bills()).find((b) => b.data.number === '7711002').id;
    await sleep(600); await synced(own); await go(own, `#/parts/bills/${id}`); await own.waitFor('document.querySelectorAll(".pt-line-job").length === 2', 'the filed one');
    await tap(own, 'Select all'); await tap(own, 'Put 2 items on a job'); await pickRow(own, 'job-a'); await sleep(300);
    await own.evaluate('document.querySelector(\'[data-line-job="0"]\').click(); true'); await pickRow(own, 'job-b');
    await own.waitFor('document.querySelectorAll("[data-job-share]").length === 2', 'both jobs on the filed one'); await synced(own); await own.shot('28-filed');
    const two = await jobOf('7711002');
    if (J(two.lines.map((l) => l.jobId)) !== J(['job-b', 'job-a']) || two.lines.some((l) => !l.billable)) throw new Error(J(two.lines));
    return 'placed item by item, before and after filing';
  });

  await step('reel charges after the sales total are an "other": read by itself, named, added by hand', async () => {
    const charges = () => own.evaluate('[...document.querySelectorAll(".pt-charge")].map((e) => [e.value, e.closest(".ios-row").querySelector("input[type=number]").value])');
    await go(own, '#/parts');
    await choose(own, 'Choose files', [put('Cable 700100200.pdf', bilingualPdf())]);
    await openWaiting(own, '700100200');
    await has(own, /THHN 10 SOL CU GY 1000C/, 'the description under the number');
    await has(own, /everything adds up/, 'the total after tax');
    if (J(await charges()) !== J([['Reel charges', '150.00']])) throw new Error(J(await charges()));
    if (await own.evaluate('document.querySelectorAll(".pt-line").length') !== 3 || await own.evaluate('document.querySelectorAll(".pt-line-warn").length')) throw new Error('the lines');
    await own.evaluate('document.querySelector(".pt-charge").scrollIntoView({ block: "center" }); true'); await sleep(300); await own.shot('29-reel-charges');
    // By hand: another one, called what the invoice calls it.
    await own.evaluate('[...document.querySelectorAll(".pt-add")].find((b) => b.textContent.trim() === "Other").click(); true');
    await own.waitFor('document.querySelectorAll(".pt-charge").length === 2 && document.activeElement === document.querySelectorAll(".pt-charge")[1]', 'a new one, ready to be named');
    await own.fill('[role=listitem]:has(~ [role=listitem] select) .pt-charge, .ios-row-wrap:nth-child(3) .pt-charge', 'Cutting charge');
    await own.fill('.ios-row-wrap:nth-child(3) input[type=number]', '25');
    await has(own, /25\.00 too much/, 'and it counts');
    await own.shot('29b-other-by-hand');
    await own.waitFor('document.querySelector(".pt-saved").textContent === "Saved"', 'saved');
    if (J((await charges())[1]) !== J(['Cutting charge', '25'])) throw new Error(J(await charges()));
    await own.evaluate('document.querySelector("[title=\\"Remove Cutting charge\\"]").click(); true');
    await has(own, /everything adds up/, 'and off again');
    // A line that is only a number asks for its description.
    await own.evaluate('document.querySelectorAll(".pt-line-top")[1].click(); true');
    await own.fill('.sheet input[name=description]', ''); await own.click('Done', TOP);
    await own.waitFor('/Add a description/.test(document.querySelectorAll(".pt-line")[1].innerText)', 'the hint'); await sleep(200);
    await own.evaluate('document.querySelector(".pt-line-add").scrollIntoView({ block: "center" }); true'); await own.shot('29c-no-description');
    await own.evaluate('document.querySelector(".pt-line-add").click(); true');
    await own.fill('.sheet input[name=description]', 'GROUND CLAMP'); await own.click('Done', TOP);
    await own.waitFor('/GROUND CLAMP/.test(document.querySelectorAll(".pt-line")[1].innerText) && !document.querySelector(".pt-line-add")', 'the words');
    await own.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await own.evaluate('document.querySelector(".pt-charge").scrollIntoView({ block: "center" }); true'); await sleep(400); await noOverflow(own, 'the charges on a phone'); await own.shot('29d-phone-charges');
    await own.send('Emulation.clearDeviceMetricsOverride'); await sleep(300);
    await own.waitFor('document.querySelector(".pt-saved").textContent === "Saved"', 'saved');
    // Columns picked on one of the four heading rows read less than Fishtape does alone: its own reading stays.
    await tap(own, 'More'); await sheetHas(own, /Start over/, 'start over on a changed one'); await tap(own, 'Which column is which', TOP); await sheetHas(own, /The row with the headings/);
    await own.evaluate(`(() => { const s = [...document.querySelectorAll('.sheet select')].find((x) => [...x.options].some((o) => /^NO. BON DE/.test(o.text))); s.value = [...s.options].find((o) => /^NO. BON DE/.test(o.text)).value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    for (const [name, role] of [['ITEM PART NUMBER /', 'partNo'], ['COMMANDÉE', 'ordered'], ['EXPÉDIÉ', 'shipped'], ['UNIT PRICE /', 'price'], ['EXTENDED AMT', 'amount']]) await own.fill(`select[aria-label="${name} is"]`, role);
    await own.shot('29e-wrong-columns');
    await tap(own, 'Read it again', TOP);
    await own.waitFor('/used its own reading/.test(document.body.innerText)', 'the word that its own reading stayed');
    await own.waitFor('document.querySelectorAll(".pt-line").length === 3 && /GROUND CLAMP BRONZE/.test(document.querySelectorAll(".pt-line")[1].innerText)', 'all three lines with their words');
    await tap(own, 'More'); await sheetHas(own, /Read it again/, 'read it again on an unchanged one'); await own.shot('29f-read-again'); await tap(own, 'Read it again', TOP);
    await own.waitFor('/Read again/.test(document.body.innerText) && document.querySelectorAll(".pt-line").length === 3', 'read again');
    await tap(own, 'More'); await tap(own, 'Not a supplier invoice', TOP); await own.waitFor('location.hash === "#/parts"', 'off the list');
    return 'read as a charge, one added and taken off by hand, and wrong columns refused';
  });

  await step('take a file out again, whole or in part, and put it back', async () => {
    const fileRow = (name) => own.evaluate(`document.querySelector('[data-file]') && [...document.querySelectorAll('[data-file]')].find((r) => r.innerText.includes(${J(name)}))?.innerText || ''`);
    const openFile = async (name) => { await go(own, '#/parts/files'); await own.waitFor(`[...document.querySelectorAll('[data-file]')].some((r) => r.innerText.includes(${J(name)}))`, `${name} under Files`); await own.evaluate(`[...document.querySelectorAll('[data-file]')].find((r) => r.innerText.includes(${J(name)})).click(); true`); await has(own, /Invoices \(\d+\)/, 'its invoices'); await sleep(300); };
    const listed = (n) => own.evaluate(`[...document.querySelectorAll('[data-inbox] [data-invoice]')].some((r) => r.innerText.includes(${J(n)}))`);
    await go(own, '#/parts');
    await choose(own, 'Choose files', [put('2026.xlsx', boxedWorkbook())]);
    await own.waitFor('/0400300/.test(document.querySelector("[data-inbox]").innerText) && !/Reading/.test(document.querySelector("[data-inbox]").innerText)', 'the Excel file read', 30000);
    await choose(own, 'Choose files', [put('one.pdf', boldTwicePdf())]);
    await has(own, /one\.pdf/, 'the PDF'); await sleep(800);
    await go(own, '#/parts/files'); await has(own, /1 on the list, 1 double/, 'the Excel copy gave way to the PDF', 20000);
    if (!/PDF/.test(await fileRow('one.pdf'))) throw new Error(await fileRow('one.pdf'));
    await own.shot('32-files');
    // A filed one says what happens to its bill, and Cancel changes nothing.
    await openFile('Westburne 7709001.pdf'); await tap(own, 'Remove it'); await sheetHas(own, /It is filed, so its bill is voided/, 'what happens to the bill'); await own.shot('33-file-filed'); await tap(own, 'Cancel', TOP); await gone(own); await has(own, /1 filed/, 'still filed');
    // The PDF goes: the Excel copy of the same invoice is on the list again.
    await openFile('one.pdf'); await tap(own, 'Remove it'); await sheetHas(own, /undo this under Files/); await tap(own, 'Remove it', TOP); await has(own, /1 removed/, 'removed');
    await openFile('2026.xlsx'); await has(own, /2 on the list/, 'both of the Excel ones', 20000);
    // Only one of them.
    await own.evaluate('document.querySelector(".pt-pickrow input").click(); true'); await sleep(200); await own.shot('34-file-pick');
    await tap(own, 'Remove 1'); await tap(own, 'Remove it', TOP); await has(own, /1 on the list, 1 removed/, 'one gone, one left'); await sleep(300); await own.shot('35-file-one-gone');
    await tap(own, 'Put 1 back'); await has(own, /2 on the list/, 'back', 20000);
    // All of it, then all of it back.
    await tap(own, 'Remove all 2'); await sheetHas(own, /Everything from/); await own.shot('36-remove-all'); await tap(own, 'Remove 2', TOP); await has(own, /2 removed/, 'all gone');
    await go(own, '#/parts'); await own.waitFor('!!document.querySelector("[data-inbox] .pt-listtools")', 'the list'); if (await listed('0400300') || await listed('0400123')) throw new Error('still on the list');
    await openFile('2026.xlsx'); await tap(own, 'Put all 2 back'); await has(own, /2 on the list/, 'all back', 20000);
    for (const dark of [false, true]) {
      await own.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await own.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
      await go(own, '#/parts/files'); await has(own, /2026\.xlsx/); await sleep(300); await noOverflow(own, 'the files on a phone'); await own.shot(`37-files-phone${dark ? '-dark' : ''}`);
      await openFile('2026.xlsx'); await own.evaluate('document.querySelector(".pt-pickrow input").click(); true'); await sleep(300); await noOverflow(own, 'one file on a phone'); await own.shot(`38-file-phone${dark ? '-dark' : ''}`);
    }
    // Ticked on the list itself.
    await go(own, '#/parts'); await own.waitFor('!!document.querySelector("[data-inbox] .pt-listtools")', 'the list'); await tap(own, 'Select', '.pt-listtools'); await sleep(200);
    await own.evaluate('[...document.querySelectorAll("[data-inbox] .pt-pickrow")].filter((r) => /04003 ?00|0400123/.test(r.innerText)).forEach((r) => r.querySelector("input").click()); true'); await sleep(300);
    await own.evaluate('document.querySelector(".pt-listtools").scrollIntoView({ block: "start" }); true'); await noOverflow(own, 'ticking on a phone'); await own.shot('39-select-phone-dark');
    await own.send('Emulation.clearDeviceMetricsOverride'); await own.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }); await sleep(400); await own.shot('39b-select');
    await tap(own, 'Remove 2'); await tap(own, 'Remove 2', TOP); await own.waitFor('!/0400300|0400123/.test(document.querySelector("[data-inbox]").innerText)', 'off the list');
    if (await own.evaluate('!!document.querySelector("[data-inbox] .pt-pickrow")')) throw new Error('still ticking');
    return 'whole file, one of it, from the list, and back';
  });

  await step('dark, and on a phone: nothing off the side', async () => {
    await own.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await go(own, `#/parts/item/${encodeURIComponent(itemKey)}`);
    await own.waitFor('!!document.querySelector("[data-chart] svg .apexcharts-series path")', 'the chart in the dark');
    await sleep(500); await own.shot('30-dark-part');
    await openWaiting(own, 'odd headings').catch(() => openWaiting(own, 'PW-9001'));
    await own.waitFor('!document.querySelector(".pt-skeleton")', 'drawn'); await own.shot('31-dark-review');
    for (const dark of [false, true]) {
      await own.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await own.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
      const n = dark ? '5' : '4';
      for (const [i, [hash, re]] of [['#/parts', /Add a supplier invoice/], ['#/parts/overview', /By supplier/i], ['#/parts/prices', /BREAKER/], ['#/parts/changes', /Went up/i], ['#/parts/jobs', /J-9002/], ['#/parts/jobs/job-b', /Parts used/i], ['#/parts/setup', /By email/i], [`#/parts/item/${encodeURIComponent(itemKey)}`, /Every purchase/i]].entries()) {
        await go(own, hash); await has(own, re, hash); await sleep(400); await noOverflow(own, hash); await own.shot(`${n}${i}-phone${dark ? '-dark' : ''}`);
      }
      await openWaiting(own, 'PW-9001'); await noOverflow(own, 'the invoice'); await own.shot(`${n}9-phone-review`);
      await own.evaluate('[...document.querySelectorAll(".pt-seg .segment")].at(-1).click(); true');
      await own.waitFor('!!document.querySelector(".pt-paper canvas")', 'the page on a phone'); await own.shot(`${n}a-phone-paper`);
    }
  });

  await step('the electrician sees none of it', async () => {
    await signIn(sam, people.sam);
    if (await railHas(sam, 'parts')) throw new Error('Parts & prices in the crew rail');
    await sam.goto('/#/parts');
    await has(sam, /No access/, 'No access');
    const c = await sam.evaluate('({ b: kelbe.store.count("bills"), v: kelbe.store.count("vendors"), h: kelbe.store.count("priceHistory") })');
    if (c.b || c.v || c.h) throw new Error(`on the phone: ${J(c)}`);
  });
  }

  // ---------- the business side: a workbook with projects, the overview, billing the customer, a copy on a drive ----------
  if (PART === 'projects' || PART === 'all') {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await step('a plan with jobs and invoices', async () => {
    await superDb.query("UPDATE tenants SET plan = 'pro' WHERE id = $1", [tg]);
    if (PART === 'projects') await signInOwner(own, people.owner); else { await own.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await own.send('Emulation.setEmulatedMedia', { features: [] }); await own.goto('/?again=1#/parts'); }
    await own.waitFor('kelbe.sync?.status().state === "synced"', 'signed in', 30000);
    await own.evaluate(`kelbe.store.saveSettings({ company: { ...kelbe.store.settings().company, name: 'Sample Electric', logo: ${J(PNG)} } }); true`);
  });

  await step('someone’s own workbook: projects on a sheet of their own become jobs, a backup tab doesn’t count twice but gives what only it has', async () => {
    const heads = ['PartNumber', 'Description', 'Quantity', 'UnitPrice', 'PricingUnit', 'LineTotal', 'InvoiceDate', 'PO', 'InvoiceNumber', 'Vendor', 'Project'];
    const stuff = [['LB-10', '1 IN PVC LB CONDULET', 6.4, 'E'], ['NMD14-2', 'NMD90 14/2 WHITE', 1050, 'KM'], ['BR-20', 'BREAKER 20A 1P', 14.2, 'E'], ['STRAP-1', 'STRAP PVC 1 IN', 62, 'C'], ['PNL-40', 'PANEL 40 CCT 200A MAIN', 398, 'E']];
    const per = { E: 1, C: 100, KM: 1000 }, projects = ['Barn reno', 'Service upgrade', 'Shop', 'Cement shed', 'House 2026', 'General repair', 'Tools', 'Yard lights', 'Well pump', 'Garage', ''], out = [];
    for (let i = 0; i < 132; i++) { const [p, d, price, u] = stuff[i % 5], q = [3, 75, 2, 100, 1][i % 5], up = Math.round(price * (1 + Math.floor(i / 30) * 0.04) * 100) / 100; out.push([p, d, q, up, u, Math.round((q * up * 100) / per[u]) / 100, `${2025 + Math.floor(i / 66)}-${String((Math.floor(i / 5.5) % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`, 'SHOP', `WP ${1000 + Math.floor(i / 3)}`, i % 4 ? 'Prairie Supply' : 'Lakehead Electrical', projects[Math.min((i * 7 + Math.floor(i / 11)) % 11, (i * 5) % 11)]]); }
    const tab = (name, rows) => ({ name, rows: rows.map((r) => ({ cells: r.map((v) => (v === '' ? null : { v })) })) });
    // The project of each line is on a sheet of its own, sorted another way; the list copies it by position, so it shows the wrong ones.
    const lineId = (r, i) => `${r[9]}|${r[8]}|${i}|${r[0]}`, given = out.map((r, i) => [lineId(r, i), r[10], r[7]]).reverse();
    const list = out.map((r, i) => [...r.slice(0, 10), '', lineId(r, i), given[i][1] || 0]);
    // Two newer invoices that only made it to the backup tab.
    const newer = [['LB-10', '1 IN PVC LB CONDULET', 4, 7, 'E', 28, '2026-08-11', 'SHOP', 'WP 9001', 'Prairie Supply', ''], ['STRAP-1', 'STRAP PVC 1 IN', 200, 70, 'C', 140, '2026-09-11', 'SHOP', 'WP 9002', 'Prairie Supply', '']];
    const book = put('My parts.xlsx', buildXlsx({ sheets: [tab('PurchaseHistory_Backup', [heads, ...newer, ...out.slice(0, 120)]), tab('Purchase History', [[...heads, 'PurchaseLineID', 'Project2'], ...list]), tab('Project Assignment', [['PurchaseLineID', 'Project', 'PO'], ...given])] }));
    await go(own, '#/parts/import');
    await choose(own, 'Choose file', [book]);
    await has(own, /Projects in the file/, 'the projects');
    await has(own, /Mostly the same purchases as/, 'the backup tab is off');
    await has(own, /matched each line by its ID and used “Project Assignment”/, 'the sheet that disagrees with itself');
    await has(own, /Bring in 2 more purchases/, 'the purchases only the backup has');
    await has(own, /2 invoices.*\$168\.00/, 'what they come to');
    await own.shot('60-workbook'); await own.evaluate('document.querySelector("[data-add-jobs]")?.scrollIntoView({ block: "center" }); true'); await own.shot('61-workbook-projects');
    const flip = () => own.evaluate('(document.querySelector("[data-only-here] input, [data-only-here] [role=switch]") || document.querySelector("[data-only-here]")).click(); true');
    await flip(); await has(own, /Bring in 132 purchases/, 'without them');
    await flip(); await has(own, /Bring in 134 purchases/, 'with them');
    await tap(own, 'Bring in 134 purchases');
    await own.waitFor('location.hash === "#/parts/overview"', 'the overview');
    await synced(own);
    const made = await row("SELECT data->>'title' AS t FROM jobs WHERE tenant_id = $1 AND data->>'notes' LIKE 'From My parts%'", [tg]);
    const sup = await row("SELECT count(*)::int AS n FROM vendors WHERE tenant_id = $1 AND data->>'name' IN ('Prairie Supply', 'Lakehead Electrical')", [tg]);
    const [{ total }] = await row("SELECT sum((r->>'amountCents')::int)::int AS total FROM price_history, jsonb_array_elements(data->'rows') r WHERE tenant_id = $1 AND data->>'file' = 'My parts.xlsx'", [tg]);
    const want = Math.round([...out, ...newer].reduce((s, r) => s + r[5] * 100, 0));
    const [barn] = await row("SELECT sum((r->>'amountCents')::int)::int AS cents FROM price_history h, jsonb_array_elements(h.data->'rows') r, jobs j WHERE h.tenant_id = $1 AND j.tenant_id = $1 AND j.data->>'title' = 'Barn reno' AND r->>'jobId' = j.id::text", [tg]);
    const barnWant = Math.round(out.filter((r) => r[10] === 'Barn reno').reduce((s, r) => s + r[5] * 100, 0));
    if (barn.cents !== barnWant) throw new Error(`Barn reno: ${barn.cents}, not ${barnWant}`);
    if (sup[0].n !== 2 || total !== want || !made.some((x) => x.t === 'Barn reno')) throw new Error(J({ made, sup, total, want }));
    return `${made.length} projects became jobs`;
  });

  await step('the overview: totals, months, projects, suppliers, in the light and the dark, on a phone', async () => {
    await own.evaluate('localStorage.setItem("ft.parts.period", "all"); true'); await go(own, '#/parts'); await go(own, '#/parts/overview');
    const drawn = '[...document.querySelectorAll(".pt-over [data-chart]")].length === 3 && [...document.querySelectorAll(".pt-over [data-chart]")].every((c) => c.querySelector("svg path"))';
    await own.evaluate('(() => { const s = document.querySelector("select[aria-label=Period]"); s.value = "all"; s.dispatchEvent(new Event("change")); return true; })()');
    await own.waitFor(drawn, 'three charts'); await sleep(500);
    await noOverflow(own, 'the overview'); await own.shot('62-overview');
    await own.evaluate('document.querySelector(".pt-over-grid").scrollIntoView(); true'); await sleep(200); await own.shot('63-overview-lower');
    const t = await main(own); for (const w of ['Barn reno', 'Prairie Supply', 'On no project', 'Most spent on']) if (!new RegExp(w, 'i').test(t)) throw new Error(`missing ${w}`);
    await own.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }); await sleep(300); await own.waitFor(drawn, 'three charts in the dark'); await sleep(500); await own.shot('64-overview-dark');
    await own.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await own.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await sleep(500); await own.waitFor(drawn, 'three charts on a phone'); await sleep(400); await noOverflow(own, 'the overview on a phone'); await own.shot('65-overview-phone');
    await own.evaluate('document.querySelector(".pt-over-grid").scrollIntoView(); true'); await sleep(200); await own.shot('66-overview-phone-lower');
    await own.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  });

  await step('bill the customer for a project at cost plus 25%, once', async () => {
    const id = await own.evaluate('kelbe.store.list("jobs").find((j) => j.title === "Barn reno").id');
    await own.evaluate('kelbe.store.add("clients", { name: "Pat Sample", type: "residential", address: "1 Test Rd", email: "", phone: "", notes: "", tags: [] }); true');
    await go(own, `#/parts/jobs/${id}`); await has(own, /Parts used/i, 'the project'); await own.shot('67-project');
    await tap(own, 'Bill the customer'); await has(own, /Customer pays/i, 'the billing page');
    await own.fill('main input[name=markup]', '25');
    const paid = await own.evaluate('kelbe.store.list("priceHistory").flatMap((h) => h.rows).filter((r) => r.jobId === ' + J(id) + ').reduce((s, r) => s + r.amountCents, 0)');
    await tap(own, 'Pick the customer'); await sheetHas(own, /Pat Sample/, 'the customers'); await tap(own, 'Pat Sample', TOP); await sleep(300); await noOverflow(own, 'the billing page'); await own.shot('68-charge');
    await tap(own, 'Make the invoice'); await own.waitFor('/^#\\/invoices\\/./.test(location.hash)', 'the draft', 15000); await has(own, /Parts & prices at cost plus 25%/, 'what it bills'); await own.shot('69-invoice');
    const inv = await own.evaluate('kelbe.store.get("invoices", decodeURIComponent(location.hash.split("/")[2]))');
    const sum = inv.lines.reduce((s, l) => s + Math.round(l.qty * l.unitCents), 0);
    if (Math.abs(sum - paid * 1.25) > paid * 0.0063 + 2) throw new Error(`billed ${sum} for ${paid}`);
    await synced(own);
    const [saved] = await row("SELECT data FROM invoices WHERE tenant_id = $1 AND id = $2", [tg, inv.id]);
    if (saved?.data.tm?.historyLineIds?.length !== inv.tm.historyLineIds.length) throw new Error('the server has no marks');
    await tap(own, 'Parts bought'); await sheetHas(own, /At the last price you paid/, 'the parts'); await own.fill('input[type=search]', 'pvc lb', 'document.querySelectorAll(".sheet")[document.querySelectorAll(".sheet").length - 1]'); await sleep(300); await own.shot('70-parts-bought');
    await own.evaluate('[...document.querySelectorAll("[data-bought]")].at(-1).click(); true'); await own.click('Done', TOP); await sleep(700);
    if (await own.evaluate(`kelbe.store.get("invoices", ${J(inv.id)}).lines.length`) !== inv.lines.length + 1) throw new Error('the part was not added');
    await tap(own, 'Preview').catch(() => tap(own, 'Print')); await own.waitFor('!!document.querySelector(".doc-sheet .doc-logo")', 'the logo on the invoice'); await own.shot('71-printed');
    await own.evaluate('document.querySelector(".sheet .doc-preview") && [...document.querySelectorAll(".sheet button")].find((b) => b.textContent.trim() === "Close")?.click(); true');
    await go(own, `#/parts/charge/${id}`); await has(own, /Everything here is billed/, 'not twice');
    return `$${(paid / 100).toFixed(2)} became $${(sum / 100).toFixed(2)}`;
  });

  await step('a file with several invoices, and one in US dollars', async () => {
    await go(own, '#/parts');
    const before = await own.evaluate('document.querySelectorAll("[data-invoice]").length');
    await choose(own, 'Choose files', [put('December.pdf', monthPdf()), put('Desert Controls.pdf', usPdf())]);
    await own.waitFor(`document.querySelectorAll("[data-invoice]").length > ${before} + 2 && !/Reading/.test(document.querySelector("[data-inbox]").innerText)`, 'more invoices than files', 30000);
    await sleep(400); await own.shot('72-several');
    const usRow = await own.evaluate('[...document.querySelectorAll("[data-invoice]")].find((r) => /US ?\\$/.test(r.innerText))?.dataset.invoice || null');
    if (!usRow) throw new Error('no US invoice on the list');
    await go(own, `#/parts/invoices/${usRow}`); await own.waitFor('!!document.querySelector(".pt-paper canvas")', 'the page'); await has(own, /US dollars/i, 'the currency'); await own.shot('73-us');
  });

  await step('file all, then a copy on the company’s own drive', async () => {
    await go(own, '#/parts'); if (PART === 'projects') await choose(own, 'Choose files', [A, B]); await has(own, /Ready to file/i, 'ready ones', 20000); await sleep(300); await tap(own, 'File all'); await sleep(500);
    await own.evaluate('[...document.querySelectorAll(".dialog button, .sheet button")].filter((b) => /^File/.test(b.textContent.trim())).at(-1)?.click(); true');
    for (let i = 0; i < 60 && !(await bills()).length; i++) await sleep(250);
    if (!(await bills()).length) throw new Error('nothing filed'); await synced(own);
    // The browser's own private folder stands in for the drive: the same kind of handle.
    await own.evaluate('window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("My SSD", { create: true }); true');
    await go(own, '#/parts/setup'); await has(own, /A copy on your own drive/i, 'the setting');
    await tap(own, 'Pick a folder or a portable drive'); await has(own, /Up to date/, 'copied', 30000);
    await own.evaluate('[...document.querySelectorAll("[data-copy]")][0].scrollIntoView({ block: "center" }); true'); await own.shot('74-copy');
    const files = await own.evaluate(`(async () => { const out = []; const walk = async (d, at) => { for await (const e of d.values()) { if (e.kind === 'directory') await walk(e, at + e.name + '/'); else out.push(at + e.name + ' ' + (await e.getFile()).size); } }; await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('My SSD'), ''); return out.sort(); })()`);
    if (!files.some((f) => /^Parts and prices\.xlsx \d{4,}/.test(f)) || !files.some((f) => /^Invoices\/\d{4}\/[^/]+\/\d{4}-\d\d-\d\d .+\.pdf \d{3,}/.test(f))) throw new Error(J(files));
    return `${files.length} files, such as ${files[0]}`;
  });
  await step('a company that never picked a currency sees Canadian dollars; a US invoice also shows its US amount', async () => {
    const id = await own.evaluate(`(() => { const s = kelbe.store; const v = s.add('vendors', { name: 'Desert Controls' });
      const b = s.add('bills', { vendorId: v.id, number: 'US-77', date: '2023-07-25', status: 'open', totalCents: 387172, lines: [{ description: 'PLC base, 6 slot', partNo: 'DC-06B', qty: 1, uom: 'EA', amountCents: 387172 }], source: { kind: 'upload', currency: 'USD', rate: 1.3184, originalCents: 293668 } });
      s.saveSettings({ currency: null }); return b.id; })()`);
    await synced(own); if ((await serverSettings()).currency !== 'CAD') throw new Error('the server left the currency empty');
    await own.evaluate('location.reload(); true'); await sleep(800); await own.waitFor('!!window.kelbe?.store', 'the app', 15000);
    const noUs = async (what) => { const t = await own.evaluate('document.querySelector("main, #main, body").innerText'); if (/US\$/.test(t)) throw new Error(`US$ on ${what}: ${t.match(/.{0,40}US\$.{0,20}/)[0]}`); return t; };
    await go(own, '#/parts'); await own.waitFor(`!!document.querySelector('[data-filed="${id}"]')`, 'the filed invoice', 15000);
    const row = await own.evaluate(`document.querySelector('[data-filed="${id}"]').innerText`); await noUs('the filed list'); await own.shot('75-currency');
    if (!/\$3,871\.72/.test(row) || !/US \$2,936\.68/.test(row)) throw new Error(row);
    await go(own, `#/parts/bills/${id}`); await has(own, /US \$2,936\.68 on the invoice, at 1\.3184/, 'the US total'); await has(own, /items and totals here are in Canadian dollars/, 'what the items are in'); await noUs('the invoice'); await own.shot('76-currency-invoice');
    await go(own, '#/parts/prices'); await has(own, /PLC base, 6 slot/, 'the item in the list');
    const key = await own.evaluate('[...document.querySelectorAll(\'a[href^="#/parts/item/"]\')].find((a) => /PLC base, 6 slot/.test(a.innerText))?.getAttribute("href") || null');
    if (!key) throw new Error('no link to the item'); await go(own, key); await has(own, /paid in US dollars, at 1\.3184/, 'the purchase'); await noUs('the item'); await own.shot('77-currency-item');
    for (const tab of ['overview', 'prices', 'changes', 'jobs']) { await go(own, `#/parts/${tab}`); await sleep(400); await noUs(tab); }
    return row.replace(/\n/g, ' | ');
  });
  await step('the iPhone app shows the plan and sells nothing (App Store guideline 3.1)', async () => {
    await go(own, '#/parts');
    await own.evaluate('window.__fetch = window.fetch; window.fetch = (u, o = {}) => window.__fetch(u, { ...o, credentials: "include" }); window.Capacitor = { isNativePlatform: () => true, Plugins: {} }; true');
    await go(own, '#/billing'); await has(own, /What your plan includes/i, 'the plan'); await own.shot('75-plan-in-the-app');
    const text = await own.evaluate('document.querySelector(".billing-page").innerText');
    if (/\$|upgrade|choose|stripe|let's talk/i.test(text)) throw new Error(text.slice(0, 400));
    await own.evaluate('window.fetch = window.__fetch; delete window.Capacitor; true');
    await go(own, '#/parts'); await go(own, '#/billing'); await has(own, /Prices in CAD/i, 'the web still sells plans'); await own.shot('76-plans-on-the-web');
  });
  }
  if (PART === 'shelf' || PART === 'all') {
  // Shelf stock and the toolbox (docs/modules/shelf.md, toolbox.md): an invoice onto the shelf, two taken for a repair, low
  // things on the shopping list, a tool from an invoice with its proof of purchase, signed out to a job.
  const phone = (p, dark = false) => p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }).then(() => p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })).then(() => sleep(350));
  const desk = (p) => p.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }).then(() => p.send('Emulation.setEmulatedMedia', { features: [] })).then(() => sleep(350));
  const click = (p, sel) => p.evaluate(`(() => { const e = [...document.querySelectorAll(${J(sel)})].at(-1); if (!e) throw new Error('missing ' + ${J(sel)}); (e.matches('button, a, input') ? e : e.querySelector('button, a, input') || e).click(); return true; })()`, { gesture: true });
  const item = async (like) => (await row("SELECT id, data FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND data->>'name' ILIKE $2", [tg, `%${like}%`]))[0];
  const onHand = (it) => Object.values(it.data.stock || {}).reduce((s, n) => s + n, 0);
  const setQty = (p, label, n) => p.fill(`.sheet input[aria-label="${label}"]`, n);
  const SHOP = put('Westburne 8800100.pdf', westburne('8800100', '2026-12-18', 'SHOP', [['PVC90-12', 'ELBOW 90 DEG PVC 1/2 IN', 10, '1.85', 'E', 18.5], ['LN-050', 'LOCKNUT STEEL 1/2 IN', 5, '0.40', 'E', 2], ['WN-RED', 'WIRE CONNECTOR RED BOX OF 100', 2, '14.00', 'E', 28], ['2904-20', 'MILWAUKEE HAMMER DRILL 18V', 1, '289.00', 'E', 289]]));

  await step('an invoice with no job goes on the shelf when it is filed', async () => {
    await superDb.query("UPDATE tenants SET plan = 'pro' WHERE id = $1", [tg]);
    // The sample price book has items with a reorder number of their own.
    await superDb.query("UPDATE items SET data = data - 'reorderPoint' WHERE tenant_id = $1", [tg]);
    if (PART === 'shelf') await signInOwner(own, people.owner); else { await desk(own); await own.goto('/?again=2#/parts'); }
    await own.waitFor('kelbe.sync?.status().state === "synced"', 'signed in', 30000);
    await go(own, '#/shelf'); await has(own, /Nothing on the shelf yet/, 'the empty shelf'); await own.shot('90-shelf-empty');
    await go(own, '#/parts'); await choose(own, 'Choose files', [SHOP]); await openWaiting(own, '8800100');
    await own.waitFor('!!document.querySelector("[data-shelf-switch]")', 'the switch');
    await click(own, '[data-shelf-switch]'); await own.waitFor('document.querySelector("[data-shelf-switch]").dataset.shelfSwitch === "1"', 'on'); await sleep(300); await own.shot('91-review-shelf');
    await tap(own, 'File invoice'); await own.waitFor('/^#\\/parts/.test(location.hash) && !/invoices/.test(location.hash)', 'filed', 15000); await synced(own);
    const e = await item('ELBOW');
    if (!e || onHand(e) !== 10) throw new Error(J(e?.data));
    await go(own, '#/shelf'); await own.waitFor('document.querySelectorAll("[data-shelf]").length === 4', 'four on the shelf');
    const worth = await own.evaluate('document.querySelector("[data-shelf-worth]").dataset.shelfWorth');
    if (worth !== '33750') throw new Error(`worth ${worth}`);
    await own.shot('92-shelf');
    return 'worth $337.50';
  });

  await step('on the filed invoice: a box holds 100, and the drill is a tool with its proof of purchase', async () => {
    const [b] = (await bills()).filter((x) => x.data.number === '8800100');
    await go(own, `#/parts/bills/${b.id}`); await own.waitFor('document.querySelectorAll("[data-shelved]").length === 4', 'the four');
    await own.evaluate('document.querySelector("[data-shelved]").scrollIntoView({ block: "center" }); true'); await own.shot('93-bill-shelf');
    await click(own, '[data-shelved="2"]'); await sheetHas(own, /How many are in each/); await setQty(own, 'How many in one', 100); await sleep(150); await own.shot('94-pack');
    await own.click('Save', TOP); await gone(own); await synced(own);
    const w = await item('WIRE CONNECTOR');
    if (onHand(w) !== 200 || Math.abs((w.data.costExact ?? w.data.costCents) - 14) > 0.5) throw new Error(J(w.data));
    await click(own, '[data-shelved="3"]'); await tap(own, 'This is a tool', TOP); await sheetHas(own, /Read the plate/, 'the tool form'); await sleep(300);
    await own.fill('.sheet input[name=serial]', 'J47AD21542904'); await own.evaluate('[...document.querySelectorAll(".sheet .shf-years button")].find((x) => x.textContent.trim() === "5 years").click(); true'); await own.shot('95-tool-from-invoice');
    await own.click('Add tool', TOP); await own.waitFor('document.querySelectorAll("[data-shelved]").length === 3', 'off the shelf', 15000); await synced(own);
    const [t] = await row('SELECT id, data FROM tools WHERE tenant_id = $1', [tg]);
    if (t.data.billId !== b.id || t.data.priceCents !== 28900 || t.data.warrantyEnd !== '2031-12-18') throw new Error(J(t.data));
    return 'the tool keeps the invoice';
  });

  await step('aisle 2, row 2, bin A, and "order when below"', async () => {
    const n = await item('LOCKNUT');
    await go(own, `#/shelf/item/${n.id}`); await own.waitFor('!!document.querySelector("[data-spot]")', 'the place'); await click(own, '[data-spot]');
    for (const [k, v] of [['aisle', '2'], ['row', '2'], ['bin', 'A']]) await own.fill(`.sheet input[name=${k}]`, v);
    await own.shot('96-spot'); await own.click('Save', TOP); await gone(own); await has(own, /Aisle 2/, 'the spot');
    await own.click('Edit', 'main'); await own.fill('.sheet input[name=reorderPoint]', '3'); await own.fill('.sheet input[name=maxStock]', '50'); await own.click('Save', TOP); await gone(own); await synced(own); await sleep(200); await own.shot('97-item');
    await go(own, '#/shelf'); await own.fill('main input[type=search]', '2-2-A'); await own.waitFor('document.querySelectorAll("[data-shelf]").length === 1 && /LOCKNUT/i.test(document.querySelector("[data-shelf]").innerText)', 'found by its spot');
  });

  await step('take two elbows for a repair: the shelf goes down and the job goes up', async () => {
    await phone(own); await go(own, '#/shelf/taken'); await go(own, '#/shelf'); await noOverflow(own, 'the shelf on a phone'); await own.shot('98-shelf-phone');
    await tap(own, 'Take items'); await sheetHas(own, /What are you taking/); await click(own, '[data-take-add]');
    const e = await item('ELBOW'); await own.waitFor(`!!document.querySelector('[data-pick="${e.id}"]')`, 'the elbow'); await pickRow(own, e.id); await own.waitFor(`!!document.querySelector('[data-take="${e.id}"]')`, 'in the basket');
    await own.evaluate('[...document.querySelectorAll(".sheet .shf-step")].at(-1).click(); true');
    await click(own, '[data-take-to]'); await own.waitFor('!!document.querySelector(\'[data-pick="__new"]\')', 'places'); await sleep(250); await own.shot('99-take-where'); await pickRow(own, '__new'); await sleep(300);
    await own.fill('.dialog input, .sheet input[type=text]', 'Repair 2027'); await own.click('Add job', TOP);
    await sheetHas(own, /Repair 2027/, 'the new job', 15000); await sleep(400); await own.shot('100-take'); await tap(own, 'Take 2', '.sheet-foot'); await gone(own); await synced(own);
    if (onHand(await item('ELBOW')) !== 8) throw new Error('not 8 left');
    const [j] = await row("SELECT id FROM jobs WHERE tenant_id = $1 AND data->>'title' = 'Repair 2027'", [tg]);
    const [m] = await row("SELECT data FROM stock_moves WHERE tenant_id = $1 AND data->>'jobId' = $2", [tg, j.id]);
    if (m.data.qty !== 2 || m.data.unitCostCents !== 185) throw new Error(J(m.data));
    if ((await row("SELECT data->>'number' AS n FROM jobs WHERE tenant_id = $1 GROUP BY 1 HAVING count(*) > 1", [tg])).length) throw new Error('two jobs with one number');
    await go(own, `#/parts/jobs/${j.id}`); await has(own, /From the shelf/i, 'the job’s shelf use'); await has(own, /\$3\.70/, 'what it cost'); await noOverflow(own, 'the project on a phone'); await own.shot('101-project-phone');
    await go(own, `#/jobs/${j.id}?tab=materials`); await own.waitFor('!!document.querySelector("[data-job-shelf]")', 'on the job'); await own.shot('102-job-material');
    await click(own, '[data-job-shelf]'); await sheetHas(own, /Bring back/); await setQty(own, 'Bring back', 1); await sleep(200); await tap(own, 'Bring back', '.sheet-foot'); await gone(own); await synced(own);
    if (onHand(await item('ELBOW')) !== 9) throw new Error('not 9 left');
    await go(own, '#/shelf/taken'); await has(own, /Brought back/, 'the history'); await own.shot('103-taken');
    await desk(own); await go(own, '#/parts/jobs'); await has(own, /Repair 2027/, 'the list of projects'); await own.shot('104-projects');
    await go(own, '#/parts/overview'); await has(own, /Taken from the shelf/i, 'the overview'); await own.shot('105-overview');
  });

  await step('the last lock nuts: on the shopping list by themselves, and bought again', async () => {
    await phone(own); const n = await item('LOCKNUT');
    await go(own, `#/shelf/item/${n.id}`); await tap(own, 'Take some'); await sheetHas(own, /What are you taking/); await setQty(own, n.data.name, 5); await click(own, '[data-take-to]'); await own.waitFor('!!document.querySelector(\'[data-pick="__shop"]\')', 'shop use'); await pickRow(own, '__shop'); await sleep(300);
    await tap(own, 'Take 5', '.sheet-foot'); await sheetHas(own, /Running low/, 'the word that it ran out'); await sheetHas(own, /On the shopping list/i); await own.shot('106-low'); await own.click('Done', TOP); await gone(own);
    await go(own, '#/shelf/list'); await own.waitFor(`!!document.querySelector('[data-buy="${n.id}"]')`, 'on the list'); await tap(own, 'Add').catch(() => null); await sleep(300);
    if (await own.evaluate('!!document.querySelector(".sheet")')) { await own.fill('.sheet input[type=search]', 'black tape'); await sleep(300); await own.evaluate('[...document.querySelectorAll(\'[data-pick^="__text"]\')].at(-1).click(); true'); await sheetHas(own, /How many/i); await own.click('Save', TOP); await gone(own); }
    await has(own, /black tape/, 'words on the list'); await noOverflow(own, 'the shopping list on a phone'); await own.shot('107-list'); await phone(own, true); await own.shot('108-list-dark'); await phone(own);
    await click(own, `[data-buy="${n.id}"]`); await has(own, /Bought or on order/i, 'ticked'); await synced(own);
    // It comes in on the next invoice, which the company has now said goes on the shelf by itself.
    await desk(own); await go(own, '#/parts/setup'); await click(own, '[data-setting="shelf"]'); await sleep(300); await own.shot('109-setting');
    await go(own, '#/parts'); await choose(own, 'Choose files', [put('Westburne 8800101.pdf', westburne('8800101', '2026-12-22', 'SHOP', [['LN-050', 'LOCKNUT STEEL 1/2 IN', 50, '0.44', 'E', 22]]))]); await openWaiting(own, '8800101');
    await own.waitFor('document.querySelector("[data-shelf-switch]")?.dataset.shelfSwitch === "1"', 'on by itself'); await tap(own, 'File invoice'); await own.waitFor('!/invoices/.test(location.hash)', 'filed', 15000); await synced(own);
    if (onHand(await item('LOCKNUT')) !== 50) throw new Error('not 50');
    await go(own, '#/shelf/list'); await has(own, /black tape/); if (/LOCKNUT/i.test(await main(own))) throw new Error('still on the list');
  });

  await step('the toolbox: a list from the notes, a serial number scanned, tools at the barn', async () => {
    await go(own, '#/toolbox'); await own.waitFor('document.querySelectorAll("[data-tool]").length === 1', 'the drill'); await tap(own, 'More').catch(() => click(own, '[aria-label="More"]')); await tap(own, 'Paste a list', TOP);
    await sheetHas(own, /What was read|Add/); await own.fill('.sheet textarea', 'Milwaukee impact driver 2953-20 SN K12BC9981\nDeWalt laser DW088K\n8 ft ladder'); await sheetHas(own, /What was read/i); await sleep(200); await own.shot('110-paste'); await tap(own, 'Add 3 tools', '.sheet-foot'); await gone(own); await synced(own);
    await phone(own); await go(own, '#/shelf'); await go(own, '#/toolbox'); await click(own, '[data-primary="sign-out"]'); await sheetHas(own, /Where it is going/i);
    for (const t of await row("SELECT id, data FROM tools WHERE tenant_id = $1 AND (data->>'name' ILIKE '%ladder%' OR data->>'name' ILIKE '%laser%')", [tg])) { await click(own, '[data-add-tool]'); await own.waitFor(`!!document.querySelector('[data-pick="${t.id}"]')`, t.data.name); await pickRow(own, t.id); await sleep(300); }
    await click(own, '[data-out-job]'); await own.waitFor('!!document.querySelector(\'[data-pick="job-b"]\')', 'the barn'); await pickRow(own, 'job-b'); await sleep(300); await own.shot('111-sign-out'); await tap(own, 'Sign out 2', '.sheet-foot'); await gone(own); await synced(own);
    await own.waitFor('document.querySelector("[data-tools]").dataset.out === "2"', 'two out'); await noOverflow(own, 'the toolbox on a phone'); await own.shot('112-toolbox-phone'); await phone(own, true); await own.shot('113-toolbox-dark'); await phone(own);
    await go(own, '#/jobs/job-b?tab=materials'); await own.waitFor('document.querySelectorAll("[data-job-tool]").length === 2', 'tools on the job'); await own.shot('114-job-tools');
    // The maker's own barcode, typed where a camera would read it.
    await go(own, '#/toolbox'); await tap(own, 'Scan'); await own.waitFor('!!document.querySelector(\'.sheet input[aria-label="Type a code"]\')', 'the scanner'); await own.fill('.sheet input[aria-label="Type a code"]', 'j47ad21542904'); await own.evaluate('(() => { const i = document.querySelector(\'.sheet input[aria-label="Type a code"]\'); const b = [...document.querySelectorAll(".sheet button")].find((x) => /^(Use|Go|Find|Enter|OK)/i.test(x.textContent.trim())); if (b) b.click(); else i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); return true; })()');
    await own.waitFor('/^#\\/toolbox\\/tool\\//.test(location.hash)', 'the drill opens'); await has(own, /J47AD21542904/, 'its serial'); await has(own, /8800100/, 'its invoice'); await sleep(600); await noOverflow(own, 'one tool on a phone'); await own.shot('115-tool-phone');
    await desk(own); await sleep(200); await own.shot('116-tool'); await go(own, '#/toolbox'); await own.shot('117-toolbox');
    await go(own, '#/toolbox/labels'); await sleep(400); await own.shot('118-tool-labels'); await go(own, '#/shelf/labels'); await sleep(400); await own.shot('119-shelf-labels');
  });

  await step('billing the customer includes what came off the shelf, once', async () => {
    const [j] = await row("SELECT id FROM jobs WHERE tenant_id = $1 AND data->>'title' = 'Repair 2027'", [tg]);
    await own.evaluate('kelbe.store.add("clients", { name: "Robin Sample", type: "residential", address: "2 Test Rd", email: "", phone: "", notes: "", tags: [] }); true');
    await go(own, `#/parts/charge/${j.id}`); await has(own, /ELBOW/i, 'the elbow'); await own.fill('main input[name=markup]', '20'); await tap(own, 'Pick the customer'); await tap(own, 'Robin Sample', TOP); await sleep(300); await own.shot('120-charge');
    await tap(own, 'Make the invoice'); await own.waitFor('/^#\\/invoices\\/./.test(location.hash)', 'the draft', 15000);
    const inv = await own.evaluate('kelbe.store.get("invoices", decodeURIComponent(location.hash.split("/")[2]))');
    if (inv.lines.length !== 1 || inv.lines[0].qty !== 1 || inv.lines[0].unitCents !== 222 || inv.tm.stockMoveIds.length !== 2) throw new Error(J({ l: inv.lines, tm: inv.tm }));
    await go(own, `#/parts/charge/${j.id}`); await has(own, /Everything here is billed/, 'not twice');
  });

  await step('an electrician takes things and signs tools out, and sees no cost', async () => {
    await signIn(sam, people.sam); await go(sam, '#/shelf'); await sam.waitFor('document.querySelectorAll("[data-shelf]").length === 3', 'the shelf'); if (/\$/.test(await main(sam))) throw new Error('a price on the shelf'); await noOverflow(sam, 'the crew’s shelf'); await sam.shot('121-crew-shelf');
    const seen = await sam.evaluate('JSON.stringify([kelbe.store.list("items"), kelbe.store.list("stockMoves"), kelbe.store.list("tools")])');
    if (/"(costCents|costExact|unitCostCents|unitCostExact|priceCents)":[1-9]/.test(seen)) throw new Error(`a cost on the phone: ${/.{60}"(costCents|costExact|unitCostCents|unitCostExact|priceCents)":[1-9].{40}/.exec(seen)?.[0]}`);
    const e = await item('ELBOW'); await go(sam, `#/shelf/item/${e.id}`); await tap(sam, 'Take some'); await click(sam, '[data-take-to]'); await sam.waitFor('!!document.querySelector(\'[data-pick="job-a"]\')', 'the jobs'); await pickRow(sam, 'job-a'); await sleep(300); await tap(sam, 'Take 1', '.sheet-foot'); await gone(sam); await synced(sam);
    const [m] = await row("SELECT data FROM stock_moves WHERE tenant_id = $1 AND data->>'jobId' = 'job-a'", [tg]);
    if (m?.data.qty !== 1 || m.data.unitCostCents !== 185) throw new Error(J(m));
    await go(sam, '#/toolbox'); await sam.waitFor('document.querySelectorAll("[data-tool]").length === 4', 'the tools'); if (/\$/.test(await main(sam))) throw new Error('a price in the toolbox'); await sam.shot('122-crew-toolbox');
  });
  }
  // To pay (docs/modules/parts.md): 130 filed invoices from two suppliers, fifty at a time, undo, a statement, terms. Alone only.
  if (PART === 'pay') {
  const phone = (p, dark = false) => p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }).then(() => p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })).then(() => sleep(350));
  const desk = (p) => p.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }).then(() => p.send('Emulation.setEmulatedMedia', { features: [] })).then(() => sleep(350));
  const ticked = (p) => p.evaluate('[...document.querySelectorAll("[data-pay-row] input:checked")].length');
  const barSays = (p, re) => p.waitFor(`new RegExp(${J(re.source)}).test(document.querySelector(".pt-paybar")?.innerText || "")`, `the bar: ${re.source}`);
  const states = async () => Object.fromEntries((await row("SELECT data->>'status' AS s, count(*)::int AS n FROM bills WHERE tenant_id = $1 AND id LIKE 'pay-%' AND deleted_at IS NULL GROUP BY 1", [tg])).map((x) => [x.s, x.n]));
  /** Synced, and the server refused nothing. */
  const saved = async (p) => { await synced(p); const no = await p.evaluate('JSON.stringify(kelbe.store.queue.filter((e) => e.state === "rejected").map((e) => [e.id, e.error]).slice(0, 2))'); if (no !== '[]') throw new Error(`refused: ${no}`); };
  const same = (a, b, what) => { if (J(a) !== J(b)) throw new Error(`${what}: ${J(a)}, not ${J(b)}`); };
  const payData = (i) => { const north = i <= 90, d = new Date(Date.UTC(2025, 0, 2 + i * 2)).toISOString().slice(0, 10), cents = 1000 + i * 100; return { number: north ? `NS ${String(960000 + i).padStart(7, '0')}` : String(766000000 + i), vendorId: north ? 'pay-north' : 'pay-bright', date: d, dueDate: d, status: 'open', jobId: 'job-a', lines: [{ description: `P-${i} · PART NUMBER ${i}`, partNo: `P-${i}`, qty: 1, uom: 'EA', per: 1, price: cents / 100, amountCents: cents, costType: 'material' }], taxes: [], subtotalCents: cents, taxCents: 0, totalCents: cents, source: { kind: 'upload', po: `BARN ${i}` } }; };

  await step('To pay lists every unpaid invoice by supplier', async () => {
    for (const [id, name] of [['pay-north', 'North Supply'], ['pay-bright', 'Bright Electric']]) await superDb.query("INSERT INTO vendors (tenant_id, id, data, created_by, updated_by) VALUES ($1, $2, $3, 'system:e2e', 'system:e2e')", [tg, id, { name, active: true }]);
    for (let i = 1; i <= 130; i++) await superDb.query("INSERT INTO bills (tenant_id, id, data, created_by, updated_by) VALUES ($1, $2, $3, 'system:e2e', 'system:e2e')", [tg, `pay-${i}`, payData(i)]);
    await signInOwner(own, people.owner);
    await own.waitFor('kelbe.sync?.status().state === "synced"', 'signed in', 30000); await saved(own);
    await go(own, '#/parts'); await tap(own, 'To pay'); await own.waitFor('location.hash === "#/parts/pay" && document.querySelectorAll("[data-pay-group]").length >= 2', 'the suppliers');
    await has(own, /130 invoices · \$9,815\.00 overdue \(130\)/, 'the total');
    await own.shot('130-to-pay');
  });

  await step('the next fifty, marked paid together, then undone', async () => {
    await own.fill('select[aria-label="Supplier"]', 'pay-north'); await sleep(250);
    await tap(own, 'Next 50'); await barSays(own, /50 ticked[\s\S]*\$1,775\.00/); same(await ticked(own), 50, 'ticked'); await own.shot('131-fifty');
    await own.click('Mark 50 paid', '.pt-paybar'); await sheetHas(own, /North Supply/); await sheetHas(own, /doesn’t send any money/);
    await own.fill('.sheet select[name=method]', 'cheque'); await own.fill('.sheet input[name=number]', '1042'); await own.shot('132-pay-sheet'); await own.click('Mark 50 paid', TOP); await gone(own);
    await own.waitFor('document.querySelector(\'[data-pay-done="50"]\')', 'the word that they are paid'); await saved(own); same(await states(), { open: 80, paid: 50 }, 'on the server'); await own.shot('133-done');
    const [b] = await row("SELECT data FROM bills WHERE tenant_id = $1 AND id = 'pay-1'", [tg]);
    if (b.data.payment.method !== 'cheque' || b.data.payment.number !== '1042' || b.data.lines.length !== 1) throw new Error(J(b.data));
    await tap(own, 'Undo'); await saved(own); same(await states(), { open: 130 }, 'after undo');
    await sleep(400); await tap(own, 'Next 50'); await sleep(200); await tap(own, 'Next 50'); await barSays(own, /90 ticked/); await tap(own, 'Clear', '.pt-paybar'); await sleep(200); same(await ticked(own), 0, 'after Clear');
    return '50 paid in one go, and back';
  });

  await step('a whole supplier with one tap, a range with Shift, and one left out', async () => {
    await own.fill('select[aria-label="Supplier"]', ''); await sleep(250);
    await own.evaluate('document.querySelector(\'[data-pay-group="pay-bright"] .pt-payhead input\').click(); true'); await barSays(own, /40 ticked/);
    await own.evaluate('document.querySelector(\'[data-pay-row="pay-95"] input\').click(); true'); await barSays(own, /39 ticked/);
    if (!(await own.evaluate('document.querySelector(\'[data-pay-group="pay-bright"] .pt-payhead input\').indeterminate'))) throw new Error('the supplier box does not say "some"');
    await own.evaluate('(() => { const a = document.querySelector(\'[data-pay-row="pay-3"] input\'), b = document.querySelector(\'[data-pay-row="pay-7"] input\'); a.click(); b.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true })); return true; })()'); await barSays(own, /44 ticked/); await own.shot('134-mixed');
    // Looking at one and coming back keeps the ticks.
    await own.evaluate('document.querySelector(\'[data-pay-row="pay-3"] .pt-payrow-open\').click(); true'); await has(own, /P-3/, 'the invoice'); await go(own, '#/parts/pay'); await barSays(own, /44 ticked/);
    await tap(own, 'Clear', '.pt-paybar');
  });

  await step('numbers pasted from a statement', async () => {
    await tap(own, 'From a list'); await sheetHas(own, /Paste the invoice numbers/);
    await own.fill('.sheet textarea', '2025-01-04  NS 0960001  $11.00\n0960002  12.00\n766000100\n5559999'); await own.click('Tick them', TOP); await sheetHas(own, /3 ticked, 1 not/); await sheetHas(own, /5559999/); await own.shot('135-from-a-list');
    await own.evaluate('document.querySelector(".sheet [aria-label=Close], .sheet .sheet-close, .sheet-head button")?.click(); true'); await gone(own); await barSays(own, /3 ticked/);
    await own.click('Mark 3 paid', '.pt-paybar'); await own.click('Mark 3 paid', TOP); await gone(own); await saved(own); same(await states(), { open: 127, paid: 3 }, 'on the server');
  });

  await step('the Paid list, by payment, and one put back', async () => {
    await own.evaluate('[...document.querySelectorAll(".pt-payview button, .pt-payview [role=radio], .pt-payview [role=tab]")].find((b) => b.innerText.trim() === "Paid").click(); true'); await own.waitFor('document.querySelectorAll("[data-pay-row]").length === 3', 'three paid'); await own.shot('136-paid');
    await own.evaluate('document.querySelector(\'[data-pay-row="pay-100"] input\').click(); true'); await own.click('Mark 1 unpaid', '.pt-paybar'); await saved(own); same(await states(), { open: 128, paid: 2 }, 'on the server');
    await own.evaluate('[...document.querySelectorAll(".pt-payview button, .pt-payview [role=radio], .pt-payview [role=tab]")].find((b) => b.innerText.trim() === "To pay").click(); true'); await sleep(300);
  });

  await step('a supplier’s terms set the due dates', async () => {
    await own.evaluate('document.querySelector(\'[data-pay-group="pay-bright"] .pt-text-btn\').click(); true'); await sheetHas(own, /When are they due/); await own.shot('137-terms'); await own.click('Save', TOP); await gone(own); await saved(own);
    const [b] = await row("SELECT data FROM bills WHERE tenant_id = $1 AND id = 'pay-130'", [tg]); const want = new Date(Date.parse(b.data.date) + 30 * 86400000).toISOString().slice(0, 10);
    same(b.data.dueDate, want, 'thirty days'); const [v] = await row("SELECT data FROM vendors WHERE tenant_id = $1 AND id = 'pay-bright'", [tg]); same(v.data.terms, 'Net 30', 'terms kept');
  });

  await step('one invoice: its part number and description, its due date, paid and not paid', async () => {
    await go(own, '#/parts/bills/pay-110'); await own.waitFor('!!document.querySelector(\'[data-line-words="0"]\')', 'Edit on the line'); await own.shot('138-invoice');
    await own.evaluate('document.querySelector(\'[data-line-words="0"]\').click(); true'); await sheetHas(own, /Part number and description/); await own.fill('.sheet input[name=partNo]', 'QO120'); await own.fill('.sheet textarea[name=description]', 'BREAKER 1P 20A PLUG ON'); await own.shot('139-words'); await own.click('Save', TOP); await gone(own); await saved(own);
    let [b] = await row("SELECT data FROM bills WHERE tenant_id = $1 AND id = 'pay-110'", [tg]); same([b.data.lines[0].partNo, b.data.lines[0].description, b.data.lines[0].amountCents, b.data.lines[0].qty], ['QO120', 'QO120 · BREAKER 1P 20A PLUG ON', 12000, 1], 'the line');
    await has(own, /BREAKER 1P 20A PLUG ON/); await go(own, '#/parts/prices'); await has(own, /QO120/, 'under its right number');
    await go(own, '#/parts/bills/pay-110'); await tap(own, 'Mark paid'); await sheetHas(own, /Paid on/); await own.click('Mark paid', TOP); await gone(own); await has(own, /Mark unpaid/, 'paid'); await saved(own); await own.shot('140-invoice-paid');
    await tap(own, 'Mark unpaid'); await has(own, /To pay/, 'to pay again'); await saved(own); [b] = await row("SELECT data FROM bills WHERE tenant_id = $1 AND id = 'pay-110'", [tg]); same([b.data.status, b.data.payment], ['open', null], 'put back');
  });

  await step('on a phone, light and dark', async () => {
    await phone(own); await go(own, '#/parts/pay'); await sleep(300); await noOverflow(own, 'To pay on a phone'); await own.shot('141-phone');
    const cut = await own.evaluate('[...document.querySelectorAll(".segmented, [role=tablist], .ios-segmented")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "hidden").length'); if (cut) throw new Error('a row of tabs is cut off');
    const short = await own.evaluate('(() => { const t = document.querySelector(".pt-tabs"); return [t.scrollWidth - t.clientWidth, ...[...t.querySelectorAll(".segment-label")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)]; })()'); if (short[0] > 1 || short.length > 1) throw new Error(`tabs do not fit: ${J(short)}`);
    await tap(own, 'Next 50'); await barSays(own, /50 ticked/); await sleep(250); await own.shot('142-phone-ticked'); await own.click('Mark 50 paid', '.pt-paybar'); await sheetHas(own, /Paid on/); await sleep(300); await own.shot('143-phone-sheet');
    await own.click('Mark 50 paid', TOP); await gone(own); await saved(own); await sleep(300); await own.shot('144-phone-done'); await phone(own, true); await own.shot('145-phone-dark'); await tap(own, 'Next 50'); await sleep(250); await own.shot('146-phone-dark-ticked'); await tap(own, 'Clear', '.pt-paybar');
    await go(own, '#/parts/bills/pay-129'); await sleep(400); await noOverflow(own, 'one invoice on a phone'); await own.shot('147-phone-invoice'); await desk(own);
  });
  }
  // Alone only: it connects a (made-up) mail account. Nothing leaves: the sending worker doesn't run here.
  if (PART === 'emails') {
  await superDb.query("UPDATE tenants SET plan = 'pro' WHERE id = $1", [tg]);
  const queued = () => row("SELECT data FROM outbox WHERE tenant_id = $1 AND data->>'kind' = ANY($2) ORDER BY created_at", [tg, ['statement', 'ticket_notice', 'ticket_copy']]);
  const press = async () => { await own.click('Email statement', 'main'); await own.waitFor('!!document.querySelector(".dialog, .sheet")', 'the question'); await sleep(400); };
  await step('emailing a statement asks first and says who gets it', async () => {
    await signInOwner(own, people.owner);
    await own.evaluate(`(() => { const s = kelbe.store; const c = s.add('clients', { name: 'Robin Sample', type: 'commercial', address: '2 Test Rd', email: 'robin@sample.test', phone: '', notes: '', tags: [], credit: { statementEmail: 'accounts@sample.test' } });
      s.add('invoices', { number: 'INV-9001', clientId: c.id, status: 'sent', issueDate: '2026-11-01', dueDate: '2026-11-15', taxes: [], lines: [{ kind: 'labour', description: 'Rough-in', qty: 1, unitCents: 185000 }] }); window.__c = c.id; return true; })()`);
    await synced(own); await go(own, '#/invoices/statements');
    await own.evaluate(`(() => { const i = document.querySelector('main [name=clientId]'); i.value = window.__c; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await has(own, /INV-9001/, 'the statement'); await press(); await own.shot('130-ask');
    if (!/accounts@sample\.test/.test(await own.evaluate('document.querySelector(".dialog, .sheet").innerText'))) throw new Error('no address in the question');
    await own.click('Cancel', '.dialog, .sheet'); await sleep(500); if ((await queued()).length) throw new Error('sent after Cancel');
  });
  await step('with no mail account it says so; with one it goes out once, to that address', async () => {
    await press(); await own.click('Send', '.dialog, .sheet'); await own.waitFor('/Connect email/.test(document.body.innerText)', 'what to do'); if ((await queued()).length) throw new Error('queued without an account');
    const st = await own.evaluate(`fetch('/api/v1/integrations/resend', { method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json', 'X-Fishtape': '1' }, body: JSON.stringify({ secrets: { 'resend.api_key': 're_${randomBytes(12).toString('hex')}', 'resend.from': 'Office <office@sample.test>' } }) }).then((r) => r.status)`);
    if (st !== 200) throw new Error(`connecting: ${st}`);
    await press(); await own.click('Send', '.dialog, .sheet'); await own.waitFor('/Statement queued to accounts@sample.test/.test(document.body.innerText)', 'it says where', 10000); await own.shot('131-sent');
    const q = await queued(); if (q.length !== 1 || q[0].data.to !== 'accounts@sample.test' || !/1,850\.00/.test(q[0].data.body)) throw new Error(J(q));
  });
  }
  if (PART === 'ai') {
  const toGoogle = [];
  process.env.GEMINI_API_KEY = 'stand-in';
  (await mod('src/ai/gemini-client.js')).setGeminiFetch(async (url) => { toGoogle.push(String(url)); return new Response(J({ candidates: [{ content: { role: 'model', parts: [{ text: 'Twelve pot lights it is.' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }), { status: 200, headers: { 'content-type': 'application/json' } }); });
  await superDb.query("UPDATE tenants SET plan = 'business' WHERE id = $1", [tg]);
  const say = async (p, text) => { await p.waitFor('!!document.querySelector(".ai-input")', 'the assistant'); await p.fill('.ai-input', text); await p.click('Send', '.ai-composer'); };
  const asked = (p) => p.waitFor('!!document.querySelector("[data-ai-ask=gemini]")', 'the question');
  const prefs = async () => (await row('SELECT prefs FROM users WHERE email = $1', [people.owner.email]))[0].prefs;
  await step('sign-in links to the privacy policy', async () => {
    await own.goto('/'); await own.waitFor('!!document.querySelector(".gate-legal a[href=\\"https://fishtapehq.com/privacy\\"]")', 'the link'); await own.shot('140-sign-in');
  });
  await step('the assistant asks before anything goes to Google, and Not now sends nothing', async () => {
    await signInOwner(own, people.owner);
    await own.evaluate('(() => { const s = kelbe.store; s.saveSettings({ modules: { ...(s.settings().modules || {}), assistant: true } }); return true; })()'); await synced(own); await go(own, '#/assistant');
    await say(own, 'Draft an estimate for 12 pot lights'); await asked(own); await sleep(400); await own.shot('141-ask');
    const t = await own.evaluate('document.querySelector(".dialog").innerText'); for (const w of [/Google/, /customers, jobs, prices/, /Privacy policy/, /Not now/]) if (!w.test(t)) throw new Error(`the question does not say ${w}: ${t}`);
    await own.click('Not now', '.dialog'); await sleep(700);
    if (toGoogle.length || (await row('SELECT 1 FROM ai_conversations WHERE tenant_id = $1', [tg])).length) throw new Error('something was sent after Not now');
    if (await own.evaluate('document.querySelector(".ai-input").value') !== 'Draft an estimate for 12 pot lights') throw new Error('what was typed was lost');
  });
  await step('Allow sends it, is remembered, and is not asked twice', async () => {
    await own.click('Send', '.ai-composer'); await asked(own); await sleep(300); await own.click('Allow', '.dialog');
    await has(own, /Twelve pot lights it is/, 'the answer', 20000); if (!toGoogle.length) throw new Error('nothing went out');
    if ((await prefs()).aiGemini !== 'on') throw new Error('not saved');
    await say(own, 'And 3 switches'); await sleep(1200); if (await own.evaluate('!!document.querySelector("[data-ai-ask]")')) throw new Error('asked twice'); await own.shot('142-answer');
  });
  await step('Account turns it off again, shows the privacy policy, and then it asks once more', async () => {
    await go(own, '#/account'); await own.waitFor('!!document.querySelector("[data-ai-allow=gemini] input")', 'the switch'); await own.evaluate('document.querySelector("[data-ai-allow=gemini]").scrollIntoView({ block: "center" }); true'); await sleep(300); await own.shot('143-account');
    if (!(await own.evaluate('!!document.querySelector("[data-privacy]")'))) throw new Error('no privacy policy in Account');
    await own.evaluate('document.querySelector("[data-ai-allow=gemini] input").click(); true'); await sleep(900); if ((await prefs()).aiGemini !== 'off') throw new Error('still allowed');
    const before = toGoogle.length; await go(own, '#/assistant'); await say(own, 'One more'); await asked(own); if (toGoogle.length !== before) throw new Error('sent while off');
    await own.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await sleep(500); await own.shot('144-ask-phone');
    const o = await own.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'); if (o > 0) throw new Error(`the page scrolls sideways by ${o}`);
    await own.click('Not now', '.dialog');
  });
  delete process.env.GEMINI_API_KEY;
  }
  if (PART === 'activity' || PART === 'all') {
  const TYPED = 'zebra crossing 9';
  const flush = async (p) => { await p.evaluate('dispatchEvent(new Event("pagehide")); true'); await sleep(700); };
  const events = (who) => row('SELECT e.kind, e.screen, e.detail FROM usage_events e JOIN usage_visits v ON v.id = e.visit_id JOIN users u ON u.id = v.user_id WHERE u.email = $1 ORDER BY v.started_at, e.n', [who.email]);
  const typeSearch = (p, v) => p.evaluate(`(() => { const i = document.querySelector('main input[type=search]'); if (!i) throw new Error('no search box'); i.focus(); i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);

  await superDb.query("UPDATE tenants SET plan = 'pro' WHERE id = $1", [tg]);
  await step('a person is told once, with the off switch beside OK', async () => {
    await signIn(sam, people.sam);
    await sam.waitFor('!!document.querySelector("[data-usage-notice]")', 'the notice');
    await sam.shot('80-notice-phone');
    const o = await sam.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'); if (o > 0) throw new Error(`the page scrolls sideways by ${o}`);
    await sam.click('OK', '[data-usage-notice]');
    await sam.waitFor('!document.querySelector("[data-usage-notice]")', 'the notice gone');
    await sam.goto('/#/jobs'); await sam.waitFor('kelbe.sync?.status().state === "synced"', 'back in', 30000); await sleep(500);
    if (await sam.evaluate('!!document.querySelector("[data-usage-notice]")')) throw new Error('told twice');
  });
  await step('screens, a dead end and a search with no results are noticed; typing is not', async () => {
    await go(sam, '#/bending'); await go(sam, '#/parts'); await go(sam, '#/jobs'); await sleep(400);
    await typeSearch(sam, TYPED); await sleep(2000);
    for (const s of ['bending', 'jobs', 'bending', 'jobs', 'bending', 'jobs']) await go(sam, `#/${s}`);
    await flush(sam);
    const got = await events(people.sam), kinds = new Set(got.map((e) => e.kind));
    for (const k of ['open', 'blocked', 'nothing']) if (!kinds.has(k)) throw new Error(`no ${k}: ${J(got)}`);
    const [{ n }] = await row("SELECT count(*)::int AS n FROM usage_events e JOIN usage_visits v ON v.id = e.visit_id WHERE e::text || v::text ILIKE '%zebra%'"); if (n) throw new Error('what was typed was kept');
    return `${got.length} things noticed`;
  });
  await step('the owner sees the notice on a computer and starts using the app', async () => {
    if (!(await railHas(own, 'parts').catch(() => false))) await signInOwner(own, people.owner);
    await own.waitFor('!!document.querySelector("[data-usage-notice]")', 'the notice'); await own.shot('81-notice-desktop');
    await own.click('OK', '[data-usage-notice]'); await go(own, '#/parts'); await go(own, '#/clients'); await flush(own);
    if (!(await events(people.owner)).some((e) => e.screen === 'parts')) throw new Error('no screens kept');
  });

  const hq = await openPage('hq', { width: 1440, height: 900, mobile: false });
  pages.push(hq);
  const boss = { email: 'harper@fishtape.test', password: `pw-${randomBytes(10).toString('hex')}` };
  await superDb.query("INSERT INTO users (email, display_name, password_hash, password_changed_at, platform_role) VALUES ($1, 'Harper HQ', $2, now(), 'hq_admin')", [boss.email, await hashSecret(boss.password)]);
  const samId = (await row('SELECT id FROM users WHERE email = $1', [people.sam.email]))[0].id;
  await step('HQ lists who used the app and where they got stuck', async () => {
    await hq.goto('/hq/index.html'); await hq.waitFor('!!document.querySelector(".hq-signin input[name=email]")', 'HQ sign-in');
    await hq.fill('input[name=email]', boss.email); await hq.fill('input[name=password]', boss.password); await hq.click('Sign in', '.hq-signin');
    await hq.waitFor('!!document.querySelector(".hq-secret")', 'the setup key');
    const code = totp((await hq.evaluate('document.querySelector(".hq-secret").textContent')).replace(/\s+/g, ''));
    await hq.fill('.hq-signin input[name=code]', await code()); await hq.click('Turn on two-step sign-in', '.hq-signin');
    await hq.waitFor('!!document.querySelector(".hq-codes")', 'recovery codes'); await hq.click('I saved them', '.hq-signin');
    await hq.waitFor('!!document.querySelector(".rail [data-page=activity]")', 'the console');
    await go(hq, '#/activity'); await has(hq, /Sam Sparks/, 'Sam'); await has(hq, /Where people get stuck/i, 'the sticking points'); await has(hq, /No results/, 'the search'); await has(hq, /Not allowed/, 'the dead end');
    await noOverflow(hq, 'the list'); await hq.shot('82-hq-everybody');
  });
  await step('HQ opens one person: every step, what they never opened, and the company can see it was looked at', async () => {
    await hq.evaluate('[...document.querySelectorAll("main tr")].find((r) => r.innerText.includes("Sam Sparks")).click(); true');
    await has(hq, /Where they got stuck/i, 'their sticking points'); await has(hq, /Could open but never did/i, 'what they never opened'); await has(hq, /Going in circles/, 'going in circles');
    await noOverflow(hq, 'one person'); await hq.shot('83-hq-person');
    await hq.evaluate('document.querySelector(".hq-visit").scrollIntoView(); true'); await hq.shot('84-hq-steps');
    await hq.evaluate('document.querySelector(".hq-pill-list")?.scrollIntoView({ block: "center" }); true'); await hq.shot('85-hq-never');
    const [{ n }] = await row("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'hq.usage_view'", [tg]); if (n !== 1) throw new Error(`${n} audit entries`);
  });
  await step('the same page on a phone and in the dark', async () => {
    await hq.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await hq.evaluate('document.querySelector("main").scrollTop = 0; document.documentElement.dataset.theme = "dark"; true'); await sleep(300);
    await noOverflow(hq, 'one person on a phone'); await hq.shot('86-hq-phone-dark');
    await go(hq, '#/activity'); await has(hq, /Sam Sparks/, 'Sam'); await noOverflow(hq, 'the list on a phone'); await hq.shot('87-hq-everybody-phone');
  });
  await step('HQ edits a member: a new role, and the company sees it', async () => {
    await hq.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await hq.evaluate('document.documentElement.dataset.theme = "light"; true'); await go(hq, `#/tenants/${tg}`); await has(hq, /Add member/, 'the button');
    const openSam = async () => { await hq.evaluate('document.querySelector("main button[title=\\"Edit Sam Sparks\\"]").click(); true'); await hq.waitFor('!!document.querySelector("select[name=role]")', 'the sheet'); await sleep(300); };
    const samRole = async () => (await row('SELECT role FROM memberships WHERE tenant_id = $1 AND user_id = $2', [tg, samId]))[0].role;
    const was = await samRole(); const next = was === 'foreman' ? 'office' : 'foreman';
    const setRole = async (to) => {
      await openSam(); if (to === next) await hq.shot('87b-hq-edit-member');
      await hq.evaluate(`(() => { const s = document.querySelector('select[name=role]'); s.value = '${to}'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await hq.click('Save');
      for (let i = 0; i < 40 && (await samRole()) !== to; i++) await sleep(150);
      if ((await samRole()) !== to) throw new Error(`still ${await samRole()}`); await sleep(600);
    };
    await setRole(next); await hq.evaluate('[...document.querySelectorAll("h2.section")].find((e) => e.textContent === "Members").scrollIntoView(); true'); await noOverflow(hq, 'the company page'); await hq.shot('87c-hq-members');
    await setRole(was);
    const [{ n }] = await row("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'hq.member_change'", [tg]); if (n !== 2) throw new Error(`${n} audit entries`);
  });
  await step('turning it off in Account deletes what was kept, and HQ says so', async () => {
    await go(sam, '#/account'); await has(sam, /Help from Fishtape/, 'the switch');
    await sam.evaluate('document.querySelector("main .segmented[aria-label^=Help]").scrollIntoView({ block: "center" }); true'); await sam.shot('88-account');
    await sam.evaluate(`(() => { const box = [...document.querySelectorAll('main [aria-label]')].find((e) => e.getAttribute('aria-label') === 'Help from Fishtape'); const b = [...box.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Off'); b.click(); return true; })()`);
    for (let i = 0; i < 40 && (await events(people.sam)).length; i++) await sleep(150);
    await go(sam, '#/bending'); await go(sam, '#/jobs'); await flush(sam);
    if ((await events(people.sam)).length) throw new Error('still kept');
    await go(hq, `#/activity/${tg}/${samId}`); await has(hq, /turned this off/, 'HQ is told'); await hq.shot('89-hq-off');
  });
  }
} catch (e) {
  if (results.every((r) => r.ok)) log('stopped between steps:', e.message);
  exitCode = 1;
} finally {
  const all = [];
  for (const p of pages) all.push(...p.consoleLines.filter((l) => /Content Security Policy|^\[(error|exception|assert)\]/.test(l) || (/^\[log:error\]/.test(l) && !/api\/(hq\/me|v1\/(me|auth\/providers))/.test(l) && !/Failed to load resource.*403/.test(l) && !/409.*\/statements\/[^/]+\/send/.test(l) /* no mail account: the test presses Send on purpose */)).map((l) => `${p.name}: ${l}`));
  writeFileSync(join(SCRATCH, 'parts-e2e-results.json'), J({ results, console: pages.map((p) => ({ name: p.name, lines: p.consoleLines.slice(-60) })) }, null, 2));
  console.log('\n==== results ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms} ms)${r.detail ? `\n      ${r.detail}` : ''}`);
  console.log(`browser console errors: ${all.length}`);
  for (const e of all.slice(0, 20)) console.log('   ', e.slice(0, 400));
  if (all.length) exitCode = 1;
  working = false; await worker.catch(() => {});
  setAnthropicClientFactory(null);
  try { ws.close(); } catch { /* ignore */ }
  chrome.kill();
  web.close();
  try { await api?.close(); } catch { /* ignore */ }
  await db.close?.();
  await ownerClient.end(); await superDb.end();
  await pgServer.stop();
  await sleep(500);
  try { rmSync(pgDir, { recursive: true, force: true }); } catch { /* Windows may hold files */ }
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(exitCode);
}
