// Accounting (#/ledger) end to end (docs/releases/accounting-gl.md): embedded Postgres 17 + the API
// (in-process) + a static server that proxies /api/ like nginx + headless Chrome over CDP:
//   owner on an iPad (1180 x 820), two-step sign-in set up in the browser: a client, job, supplier,
//     invoice, payment and bill go up by sync push before the ledger is on; then the owner turns the
//     ledger on from the first of the month (Overview), reads the headline numbers, the trial balance,
//     profit and loss, balance sheet and an account's detail, posts and reverses a manual journal
//     entry, reads the chart, and imports opening balances from a trial-balance CSV (Setup); pays the
//     bill by cheque (Pay bills), reconciles the bank to a statement (Bank), and previews the month's
//     GST/HST return (Tax).
//   then the same owner at phone width (390 x 844): no screen scrolls sideways.
// No browser console errors or uncaught exceptions anywhere.
//
//   cd server && npm ci
//   node electrical-app/tests/e2e/ledger.e2e.mjs [scratch dir]
// CHROME_PATH overrides the Chrome binary. Not part of `node --test electrical-app/tests/*.test.mjs`.
import { spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as netServer } from 'node:net';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join, extname, normalize, resolve as resolvePath } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';

const WT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRATCH = process.argv[2] || mkdtempSync(join(tmpdir(), 'fishtape-lg-e2e-'));
mkdirSync(SCRATCH, { recursive: true });
const SERVER = join(WT, 'server');
const APPDIR = join(WT, 'electrical-app');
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
const db = createDb({ app: createPool(dbUrl('fishtape_app', roles.app_password), { max: 8 }) });
await seed({ db, ownerClient, log: () => {} });

// TG Electrical: the owner signs in with a known password (two-step sign-in is set up on first sign-in).
const tg = (await superDb.query("SELECT id FROM tenants WHERE name = 'TG Electrical'")).rows[0].id;
const people = {};
{
  const password = `pw-${randomBytes(10).toString('hex')}`;
  await superDb.query('UPDATE users SET password_hash = $2, password_changed_at = now() WHERE email = $1', ['owner@tgelectrical.test', await hashSecret(password)]);
  people.owner = { email: 'owner@tgelectrical.test', password };
}
log('seeded TG Electrical with an owner');

const apiPort = await freePort();
const webPort = await freePort();
const ORIGIN = `http://localhost:${webPort}`;
const config = readConfig({ APP_ENV: 'local', PUBLIC_ORIGIN: ORIGIN, DATABASE_URL: dbUrl('fishtape_app', roles.app_password), RATE_LIMIT: 'off', LOG_LEVEL: 'warn', PORT: String(apiPort) });
let api = null;
async function apiUp() { api = await buildApp({ config, db }); await api.listen({ port: apiPort, host: '127.0.0.1' }); log('API up'); }
await apiUp();

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.md': 'text/markdown; charset=utf-8' };
const web = createServer((rq, rs) => {
  const url = new URL(rq.url, ORIGIN);
  if (url.pathname.startsWith('/api/')) {
    const up = httpRequest({ host: '127.0.0.1', port: apiPort, method: rq.method, path: rq.url, headers: { ...rq.headers, 'x-forwarded-for': '127.0.0.1' } }, (r) => { rs.writeHead(r.statusCode, r.headers); r.pipe(rs); });
    up.on('error', () => { if (!rs.headersSent) { rs.writeHead(502, { 'content-type': 'text/html' }); rs.end('<h1>502 Bad Gateway</h1>'); } });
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
  // userGesture: a tap in the real app; needed where the page opens a file picker.
  const evaluate = async (expression, { gesture = false } = {}) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: gesture });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expression, what, ms = 20000) => {
    const end = Date.now() + ms;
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
    async shot(file) { try { const { data } = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SCRATCH, `${file}.png`), Buffer.from(data, 'base64')); } catch { /* ignore */ } },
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
const row = async (sql, args = []) => (await superDb.query(sql, args)).rows;
/** Pick an option of a <select> (the last one matching `sel`) by its visible label. */
const pickOption = (p, sel, label) => p.evaluate(`(() => {
  const s = [...document.querySelectorAll(${J(sel)})].at(-1); if (!s) throw new Error('no select ' + ${J(sel)});
  const o = [...s.options].find((x) => x.textContent.trim() === ${J(label)}); if (!o) throw new Error('no option ' + ${J(label)} + ': ' + [...s.options].map((x) => x.textContent).join('|'));
  s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
/** The ledger body has drawn (no "Loading…" row left in main). */
const settled = (p, what) => p.waitFor('!!document.querySelector("main .lg-body") && !/Loading…/.test(document.querySelector("main .lg-body").textContent)', what);
/** KPI tiles as { label: value } (textContent: CSS upper-cases the labels on screen). */
const tiles = (p) => p.evaluate('Object.fromEntries([...document.querySelectorAll("main .lg-kpis .mx-tile")].map((t) => [t.querySelector(".mx-tile-label").textContent, t.querySelector(".mx-tile-value").textContent]))');
/** The report table's rows as arrays of cell text. */
const reportRows = (p) => p.evaluate('[...document.querySelectorAll("main .lg-report tbody tr")].map((r) => [...r.children].map((c) => c.textContent.trim()))');
const noStray = async (p, where) => {
  const t = await p.evaluate('document.querySelector("main").innerText');
  const m = t.match(/[\s\S]{0,60}\b(null|undefined|NaN)\b[\s\S]{0,60}/);
  if (m) throw new Error(`stray text on ${where}: ${J(m[0])}`);
};

const CSV = join(SCRATCH, 'opening-trial-balance.csv');
writeFileSync(CSV, ['Trial Balance', 'TG Electrical', '', 'Account,Debit,Credit', '"Bank: chequing",2500.00,', 'Petty cash,150.00,', 'Opening balance equity,,2650.00', 'TOTAL,2650.00,2650.00', ''].join('\r\n'));

try {
  await superDb.query("UPDATE tenants SET plan = 'pro' WHERE id = $1", [tg]);
  const own = await openPage('owner-ipad', { width: 1180, height: 820, mobile: false, touch: true });
  pages.push(own);
  let today = '', first = '', fmt = null;
  const money = (c, whole = false) => own.evaluate(`import("/js/ui.js").then((m) => m.fmtMoney(${c}, ${J({ whole })}))`);
  // Invoice: 10 h labour at $90 + 2 panels at $125 = $1,150.00, GST 5% $57.50, total $1,207.50.
  const SUB = 90000 + 25000, GST = 5750, TOTAL = SUB + GST, PAID = 50000;
  const BILL_LINES = 20000, BILL_GST = 1000, BILL_TOTAL = BILL_LINES + BILL_GST;

  await step('a company with a client, job, supplier, invoice, payment and bill (ledger still off)', async () => {
    await signInOwner(own, people.owner);
    today = await own.evaluate('import("/js/ui.js").then((m) => m.today())');
    first = `${today.slice(0, 7)}-01`;
    await own.evaluate(`(() => {
      const s = kelbe.store, d = ${J(today)};
      s.add("clients", { id: "cl-e2e", name: "Harbour Dental", type: "commercial", email: "", phone: "", address: "1 Harbour St", notes: "", tags: [] });
      s.add("jobs", { id: "job-e2e", number: "J-7001", title: "Operatory lights", clientId: "cl-e2e", address: "1 Harbour St", status: "in-progress", startDate: d, endDate: d, crewIds: [], estimateId: null, description: "", changeOrders: [] });
      s.add("vendors", { id: "ven-e2e", name: "Nedco Winnipeg", email: "", active: true, terms: "Net 30", accountNumber: "" });
      s.add("invoices", { id: "inv-e2e", number: "INV-3001", clientId: "cl-e2e", jobId: "job-e2e", status: "sent", issueDate: d, dueDate: d,
        taxes: [{ id: "GST", label: "GST", pct: 5 }], taxPct: 5, markupPct: 0,
        lines: [{ kind: "labour", qty: 10, unitCents: 9000, description: "Labour" }, { kind: "material", qty: 2, unitCents: 12500, description: "Panel" }] });
      s.add("payments", { id: "pay-e2e", invoiceId: "inv-e2e", clientId: "cl-e2e", jobId: "job-e2e", amountCents: ${PAID}, method: "transfer", date: d, reference: "ET-55" });
      s.add("bills", { id: "bill-e2e", kind: "bill", status: "open", number: "NED-77", vendorId: "ven-e2e", date: d,
        lines: [{ description: "Wire", qty: 2, unitCents: 10000, costType: "material", jobId: "job-e2e" }], taxes: [{ id: "GST", label: "GST", cents: ${BILL_GST} }] });
      return true; })()`);
    await synced(own);
    const got = {};
    for (const [t, id] of [['clients', 'cl-e2e'], ['jobs', 'job-e2e'], ['vendors', 'ven-e2e'], ['invoices', 'inv-e2e'], ['payments', 'pay-e2e'], ['bills', 'bill-e2e']]) {
      got[t] = (await row(`SELECT 1 FROM ${t} WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`, [tg, id])).length;
    }
    if (Object.values(got).some((n) => n !== 1)) throw new Error(`on the server: ${J(got)}`);
    const gl = await row('SELECT count(*)::int AS n FROM gl_entries WHERE tenant_id = $1', [tg]);
    if (gl[0].n) throw new Error(`${gl[0].n} entries before the ledger is on`);
    fmt = { total: await money(TOTAL), sub: await money(SUB) };
    return `today ${today}; six records on the server, invoice ${fmt.total}, no journal entries yet`;
  });

  await step('Overview: turn the ledger on from the first of the month; the headline numbers', async () => {
    await own.goto('/#/ledger');
    await own.waitFor('!!document.querySelector("main input[name=startDate]")', 'the setup card');
    const intro = await own.evaluate('document.querySelector("main .lg-intro")?.textContent || ""');
    if (!/Turn on the ledger/.test(intro)) throw new Error(`setup card: ${intro.slice(0, 120)}`);
    const dflt = await own.evaluate('document.querySelector("main input[name=startDate]").value');
    if (dflt !== first) throw new Error(`default start date ${dflt}, want ${first}`);
    await own.fill('main input[name=startDate]', first);
    await own.shot('l01-setup');
    await own.click('Turn on the ledger', 'main');
    await own.waitFor('!!document.querySelector("main .lg-kpis")', 'the KPI tiles', 30000);
    const k = await tiles(own);
    const want = { Cash: await money(PAID, true), Receivables: await money(TOTAL - PAID, true), Payables: await money(BILL_TOTAL, true), 'Tax owing': await money(GST - BILL_GST, true), 'Revenue YTD': await money(SUB, true) };
    for (const [label, v] of Object.entries(want)) if (k[label] !== v) throw new Error(`${label}: ${k[label]}, want ${v} (${J(k)})`);
    const s = (await row("SELECT enabled, to_char(start_date, 'YYYY-MM-DD') AS d FROM gl_settings WHERE tenant_id = $1", [tg]))[0];
    if (!s?.enabled || s.d !== first) throw new Error(`gl_settings: ${J(s)}`);
    const main = await own.evaluate('document.querySelector("main").textContent');
    if (!/Posting problems · 0/.test(main)) throw new Error('posting problems listed');
    await noStray(own, 'Overview');
    await own.shot('l02-overview');
    return Object.entries(k).map(([a, b]) => `${a} ${b}`).join(', ');
  });

  await step('Reports: trial balance, profit & loss, balance sheet, account detail', async () => {
    await own.click('Reports', 'main .lg-seg');
    await own.waitFor('location.hash.startsWith("#/ledger/reports") && !!document.querySelector("main .lg-report h2")', 'the trial balance');
    if (await own.evaluate('document.querySelector("main .lg-report h2").textContent') !== 'Trial balance') throw new Error('not the trial balance');
    await own.waitFor('!!document.querySelector("main .lg-balanced.is-ok")', 'Balanced on the trial balance');
    const tb = await reportRows(own);
    const total = tb.find((r) => r[0] === 'Total');
    // Debits: AR 707.50 + bank 500 + materials 200 + ITC 10; credits: sales 1,150 + GST 57.50 + AP 210.
    const tbTotal = await money((TOTAL - PAID) + PAID + BILL_LINES + BILL_GST);
    if (!total || total[1] !== total[2] || total[1] !== tbTotal) throw new Error(`trial balance total ${J(total)}; want ${tbTotal}`);
    await own.shot('l03-tb');
    // Profit & loss: income = the invoice subtotal.
    await pickOption(own, 'main select[name=report]', 'Profit & loss');
    await own.waitFor('document.querySelector("main .lg-report h2")?.textContent === "Profit and loss"', 'profit and loss');
    const pl = await reportRows(own);
    const inc = pl.find((r) => r[0] === 'Total income');
    if (!inc || inc[1] !== fmt.sub) throw new Error(`total income ${J(inc)}, want ${fmt.sub}`);
    const net = pl.find((r) => r[0] === 'Net income');
    if (!net || net[1] !== await money(SUB - BILL_LINES)) throw new Error(`net income ${J(net)}`);
    await own.shot('l04-pl');
    // Balance sheet: balanced.
    await pickOption(own, 'main select[name=report]', 'Balance sheet');
    await own.waitFor('document.querySelector("main .lg-report h2")?.textContent === "Balance sheet"', 'balance sheet');
    await own.waitFor('!!document.querySelector("main .lg-balanced.is-ok")', 'Balanced on the balance sheet');
    const bs = await reportRows(own);
    const ta = bs.find((r) => r[0] === 'Total assets'), le = bs.find((r) => r[0] === 'Liabilities and equity');
    if (!ta || !le || ta[1] !== le[1]) throw new Error(`assets ${J(ta)} vs liabilities and equity ${J(le)}`);
    await own.shot('l05-bs');
    // Tap Accounts receivable: its detail, closing at what is still owed.
    const clicked = await own.evaluate('(() => { const b = [...document.querySelectorAll("main .lg-acct")].find((x) => /Accounts receivable/.test(x.textContent)); if (!b) return null; b.click(); return b.textContent; })()');
    if (!clicked) throw new Error('no Accounts receivable button on the balance sheet');
    await own.waitFor('/r=account/.test(location.hash) && /Accounts receivable/.test(document.querySelector("main .lg-report h2")?.textContent || "")', 'the account detail');
    const ad = await reportRows(own);
    const closing = ad.find((r) => r[1] === 'Closing balance');
    if (!closing || closing[4] !== await money(TOTAL - PAID)) throw new Error(`closing ${J(closing)}`);
    if (ad.filter((r) => r.length === 5 && r[0] === today).length !== 2) throw new Error(`want the invoice and the payment lines: ${J(ad)}`);
    const sel = await own.evaluate('document.querySelector("main select[name=account]")?.selectedOptions[0]?.textContent || ""');
    if (!/Accounts receivable/.test(sel)) throw new Error(`account picker shows ${sel}`);
    await noStray(own, 'account detail');
    await own.shot('l06-account');
    return `TB ${total[1]} = ${total[2]}; income ${inc[1]}; BS ${ta[1]} = ${le[1]}; ${clicked} closes at ${closing[4]}`;
  });

  let manualId = null;
  await step('Journal: automatic entries; post a manual entry; reverse it', async () => {
    await own.goto('/#/ledger/journal');
    await own.waitFor('document.querySelectorAll("main .lg-entry").length >= 3', 'the entries');
    const memos = await own.evaluate('[...document.querySelectorAll("main .lg-entry-memo")].map((x) => x.textContent)');
    for (const m of ['Invoice INV-3001', 'Payment ET-55', 'Bill NED-77']) if (!memos.includes(m)) throw new Error(`no "${m}" in ${J(memos)}`);
    // Entries start closed (their lines take no space); tapping the invoice's shows its lines.
    const shown = await own.evaluate('[...document.querySelectorAll("main .lg-entry-lines")].filter((p) => p.getClientRects().length).length');
    if (shown) throw new Error(`${shown} entries show their lines before being tapped`);
    await own.evaluate('(() => { const e = [...document.querySelectorAll("main .lg-entry")].find((x) => x.querySelector(".lg-entry-memo").textContent === "Invoice INV-3001"); e.querySelector(".lg-entry-head").click(); return true; })()');
    const lines = await own.waitFor('(() => { const e = [...document.querySelectorAll("main .lg-entry")].find((x) => x.querySelector(".lg-entry-memo").textContent === "Invoice INV-3001"); const p = e.querySelector(".lg-entry-lines"); return p.getClientRects().length && e.querySelector(".lg-entry-head").getAttribute("aria-expanded") === "true" && p.querySelectorAll("tbody tr").length; })()', 'the invoice lines');
    await own.click('New journal entry', 'main');
    await own.waitFor('document.querySelectorAll("[role=dialog] .lg-line").length === 2', 'the entry sheet');
    await own.fill('[role=dialog] input[name=memo]', 'Reclass office supplies');
    const pickLine = (i, label) => own.evaluate(`(() => { const s = document.querySelectorAll("[role=dialog] .lg-line select")[${i}]; const o = [...s.options].find((x) => x.textContent === ${J(label)}); if (!o) throw new Error("no option ${label}"); s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    const amount = (i, which, v) => own.evaluate(`(() => { const el = document.querySelectorAll("[role=dialog] .lg-line")[${i}].querySelector("input[aria-label=${which}]"); el.value = ${J(v)}; el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
    await pickLine(0, '6200 Office and software');
    await amount(0, 'Debit', '125.00');
    await pickLine(1, '1000 Bank: chequing');
    await amount(1, 'Credit', '120.00');
    await own.waitFor('/Off by/.test(document.querySelector("[role=dialog] .lg-totals").textContent)', 'Off by');
    await amount(1, 'Credit', '125.00');
    await own.waitFor('/Balanced/.test(document.querySelector("[role=dialog] .lg-totals").textContent)', 'Balanced in the sheet');
    await own.shot('l07-entry-sheet');
    await own.click('Post entry', '[role=dialog]');
    await own.waitFor('!document.querySelector("[role=dialog]") && [...document.querySelectorAll("main .lg-entry-memo")].some((x) => x.textContent === "Reclass office supplies")', 'the manual entry in the list');
    const m = (await row("SELECT id, source FROM gl_entries WHERE tenant_id = $1 AND memo = 'Reclass office supplies'", [tg]))[0];
    if (m?.source !== 'manual') throw new Error(J(m));
    manualId = m.id;
    // Reverse it.
    await own.evaluate(`(() => { const e = document.querySelector('main .lg-entry[data-entry="${manualId}"]'); e.querySelector(".lg-entry-head").click(); return true; })()`);
    await own.click('Reverse', `main .lg-entry[data-entry="${manualId}"]`);
    await own.waitFor('!!document.querySelector("[role=dialog] input")', 'the reverse prompt');
    await own.click('Reverse', '[role=dialog]');
    await own.waitFor(`!!document.querySelector('main .lg-entry[data-entry="${manualId}"]') && /reversed/.test(document.querySelector('main .lg-entry[data-entry="${manualId}"] .lg-entry-sub').textContent)`, 'reversed badge', 20000);
    const rev = await row('SELECT memo FROM gl_entries WHERE tenant_id = $1 AND reverses = $2', [tg, manualId]);
    if (rev.length !== 1) throw new Error(`reversals: ${J(rev)}`);
    const badges = await own.evaluate('[...document.querySelectorAll("main .lg-entry .lg-entry-sub")].map((x) => x.textContent)');
    if (!badges.some((b) => /^Reversal/.test(b))) throw new Error(`no Reversal entry: ${J(badges)}`);
    await noStray(own, 'the journal');
    await own.shot('l08-journal');
    return `${memos.length} automatic entries (invoice has ${lines} lines); manual $125.00 posted; reversed as "${rev[0].memo}"`;
  });

  await step('Accounts: the chart grouped by type', async () => {
    await own.click('Accounts', 'main .lg-seg');
    await own.waitFor('location.hash.startsWith("#/ledger/accounts") && document.querySelectorAll("main .lg-chart").length >= 6', 'the chart');
    const heads = await own.evaluate('[...document.querySelectorAll("main .lg-chart")].map((g) => g.querySelector(".ios-group-header, header, h2, h3")?.textContent || g.textContent.slice(0, 30))');
    const want = ['Assets', 'Liabilities', 'Equity', 'Income', 'Cost of sales', 'Expenses'];
    for (const [i, w] of want.entries()) if (!(heads[i] || '').startsWith(`${w} · `)) throw new Error(`group ${i}: ${heads[i]} (want ${w})`);
    const ar = await own.evaluate('(() => { const r = [...document.querySelectorAll("main .lg-chart .ios-row")].find((x) => x.querySelector(".ios-row-title")?.textContent === "Accounts receivable"); return r?.querySelector(".ios-row-value")?.textContent; })()');
    if (ar !== await money(TOTAL - PAID)) throw new Error(`Accounts receivable shows ${ar}`);
    await noStray(own, 'the chart');
    await own.shot('l09-accounts');
    return heads.join(' | ');
  });

  await step('Setup: opening balances from a trial-balance CSV; still balanced', async () => {
    await own.goto('/#/ledger/setup');
    await own.waitFor('/Opening balances from QuickBooks/.test(document.querySelector("main").textContent)', 'the setup tab');
    const dateVal = await own.evaluate('document.querySelector("main input[name=openingDate]").value');
    own.chooser.length = 0;
    await own.evaluate('(() => { const r = [...document.querySelectorAll("main button.ios-row")].find((b) => /Choose the trial balance file/.test(b.textContent)); if (!r) throw new Error("no file row"); r.click(); return true; })()', { gesture: true });
    for (let i = 0; i < 50 && !own.chooser.length; i++) await sleep(100);
    if (!own.chooser.length) throw new Error('no file chooser opened');
    await own.send('DOM.setFileInputFiles', { files: [CSV], backendNodeId: own.chooser[0].backendNodeId });
    await own.waitFor('!!document.querySelector("main .lg-opening-result .mx-summary")', 'the preview');
    const pv = await own.evaluate('Object.fromEntries([...document.querySelectorAll("main .lg-opening-result .mx-tile")].map((t) => [t.querySelector(".mx-tile-label").textContent, t.querySelector(".mx-tile-value").textContent]))');
    if (pv.Matched !== '3' || pv.Missing !== '0' || pv.Difference !== await money(0)) throw new Error(`preview ${J(pv)}`);
    await own.shot('l10-opening-preview');
    await own.click('Post opening balances', 'main');
    await own.waitFor('!!document.querySelector("[role=dialog]")', 'the confirm dialog');
    await own.click('Post', '[role=dialog]');
    await own.waitFor('/It balanced to the cent/.test(document.querySelector("main .lg-opening-result").textContent)', 'posted');
    const o = (await row("SELECT to_char(date, 'YYYY-MM-DD') AS d, source FROM gl_entries WHERE tenant_id = $1 AND source = 'opening'", [tg]));
    if (o.length !== 1 || o[0].d !== dateVal) throw new Error(`opening entries ${J(o)} (date field ${dateVal})`);
    await own.shot('l11-opening-posted');
    await own.goto(`/#/ledger/reports?r=tb&asOf=${today}`);
    await own.waitFor('!!document.querySelector("main .lg-report h2")', 'the trial balance');
    await own.waitFor('!!document.querySelector("main .lg-balanced.is-ok")', 'Balanced after the opening balances');
    const total = (await reportRows(own)).find((r) => r[0] === 'Total');
    const bank = (await reportRows(own)).find((r) => /Bank: chequing/.test(r[0]));
    if (!total || total[1] !== total[2]) throw new Error(`total ${J(total)}`);
    if (!bank || bank[1] !== await money(PAID + 250000)) throw new Error(`bank ${J(bank)}`);
    return `opening dated ${dateVal}: ${J(pv)}; TB ${total[1]} = ${total[2]}, bank ${bank[1]}`;
  });

  await step('Pay bills: aging, tick NED-77, pay by cheque, void-proof register', async () => {
    await own.click('Pay bills', 'main .lg-seg');
    await own.waitFor('location.hash.startsWith("#/ledger/pay") && !!document.querySelector("main [data-bill=bill-e2e]")', 'the open bill');
    const k = await tiles(own);
    if (k['Owed to suppliers'] !== await money(BILL_TOTAL, true)) throw new Error(`aging tiles ${J(k)}`);
    const firstNo = await own.evaluate('document.querySelector("main input[name=firstNumber]").value');
    if (firstNo !== '1') throw new Error(`first cheque number ${firstNo}`);
    await own.fill('main input[name=firstNumber]', 1001);
    await own.evaluate('document.querySelector("main [data-bill=bill-e2e] input[type=checkbox]").click(); true');
    const tot = await own.evaluate('document.querySelector("main .lg-pay-total").textContent');
    if (!tot.includes(await money(BILL_TOTAL))) throw new Error(`selection total: ${tot}`);
    await noStray(own, 'Pay bills');
    await own.shot('l14-pay-bills');
    await own.click('Pay selected bills', 'main');
    await own.waitFor('!!document.querySelector("[role=dialog]")', 'the confirm dialog');
    await own.click('Pay', '[role=dialog]');
    await own.waitFor('[...document.querySelectorAll("[role=dialog]")].some((d) => d.getAttribute("aria-label") === "Bills paid")', 'the result sheet');
    await own.shot('l15-bills-paid');
    await own.click('Done', '[role=dialog]');
    const pm = await row("SELECT number, method, status, amount_cents::int AS c FROM gl_payments WHERE tenant_id = $1", [tg]);
    if (pm.length !== 1 || String(pm[0].number) !== '1001' || pm[0].method !== 'cheque' || pm[0].status !== 'issued' || pm[0].c !== BILL_TOTAL) throw new Error(`gl_payments ${J(pm)}`);
    const b = (await row("SELECT data->>'status' AS s, data->'payment'->>'number' AS n FROM bills WHERE tenant_id = $1 AND id = 'bill-e2e'", [tg]))[0];
    if (b.s !== 'paid' || b.n !== '1001') throw new Error(`bill ${J(b)}`);
    const e = await row("SELECT count(*)::int AS n FROM gl_entries WHERE tenant_id = $1 AND source LIKE 'cheque:%'", [tg]);
    if (e[0].n !== 1) throw new Error(`${e[0].n} cheque entries`);
    await own.waitFor('/Nothing to pay/.test(document.querySelector("main").textContent) && /1001/.test(document.querySelector("main").textContent)', 'the emptied list and the register');
    return `cheque 1001 for ${await money(BILL_TOTAL)}; bill paid; one cheque entry`;
  });

  await step('Bank: reconcile the chequing account to a statement; finish when the difference is zero', async () => {
    const bankId = (await row("SELECT id FROM gl_accounts WHERE tenant_id = $1 AND key = 'bank'", [tg]))[0].id;
    const bal = (await row('SELECT COALESCE(sum(l.cents), 0)::int AS c FROM gl_lines l WHERE l.tenant_id = $1 AND l.account_id = $2', [tg, bankId]))[0].c;
    if (bal !== PAID + 250000 - BILL_TOTAL) throw new Error(`bank balance ${bal}`);
    await own.click('Bank', 'main .lg-seg');
    await own.waitFor(`location.hash.startsWith("#/ledger/bank") && !!document.querySelector("main [data-account='${bankId}']")`, 'the bank account row');
    await own.evaluate(`document.querySelector("main [data-account='${bankId}']").click(); true`);
    await own.waitFor('!!document.querySelector("[role=dialog] input[name=statementBalance]")', 'the statement sheet');
    await own.fill('[role=dialog] input[name=statementDate]', today);
    await own.fill('[role=dialog] input[name=statementBalance]', (bal / 100).toFixed(2));
    await own.click('Start', '[role=dialog]');
    await own.waitFor('/^#\\/ledger\\/bank\\/.+/.test(location.hash) && !!document.querySelector("main .lg-tick")', 'the reconciliation');
    const off = await own.evaluate('document.querySelector("main .action-bar [data-primary=ledger-rec-finish]").textContent.trim()');
    if (!/^Off by/.test(off)) throw new Error(`before ticking the bar says ${J(off)}`);
    for (let i = 0; i < 4; i++) {
      const left = await own.evaluate('[...document.querySelectorAll("main .lg-tick input[type=checkbox]")].filter((c) => !c.checked).length');
      if (!left) break;
      await own.click('Tick all', 'main');
      await sleep(600);
    }
    await own.waitFor('document.querySelector("main .action-bar [data-primary=ledger-rec-finish]").textContent.trim() === "Finish"', 'a zero difference');
    await noStray(own, 'the reconciliation');
    await own.shot('l16-rec-balanced');
    await own.click('Finish', 'main .action-bar');
    await own.waitFor('!!document.querySelector("main .lg-balanced.is-ok")', 'Reconciled');
    const r = await row("SELECT status, statement_cents::int AS s, cleared_cents::int AS c FROM gl_recs WHERE tenant_id = $1", [tg]);
    if (r.length !== 1 || r[0].status !== 'done' || r[0].s !== bal || r[0].c !== bal) throw new Error(`gl_recs ${J(r)}`);
    const n = (await row('SELECT count(*)::int AS n FROM gl_cleared WHERE tenant_id = $1', [tg]))[0].n;
    await own.shot('l17-rec-done');
    return `statement ${await money(bal)}; ${n} lines cleared; reconciled`;
  });

  await step('Tax: the GST/HST return for this month so far (preview; it files once the month ends)', async () => {
    await own.click('Tax', 'main .lg-seg');
    await own.waitFor('location.hash.startsWith("#/ledger/tax") && !!document.querySelector("main select[name=kind]")', 'the tax tab');
    await own.fill('main input[name=from]', first);
    await own.fill('main input[name=to]', today);
    await own.waitFor('!!document.querySelector("main .lg-table tr.lg-grand")', 'the return lines');
    await own.waitFor(`(() => { const t = [...document.querySelectorAll("main .lg-table tbody tr")].map((r) => r.textContent); return t.some((x) => x.startsWith("105")); })()`, 'line 105');
    const lines = await own.evaluate('[...document.querySelectorAll("main .lg-table tbody tr")].map((r) => [...r.children].map((c) => c.textContent.trim()))');
    const get = (no) => lines.find((l) => l[0] === no)?.[2];
    if (get('105') !== await money(GST)) throw new Error(`line 105 ${get('105')} (${J(lines)})`);
    if (get('108') !== await money(BILL_GST)) throw new Error(`line 108 ${get('108')} (${J(lines)})`);
    if (get('109') !== await money(GST - BILL_GST)) throw new Error(`line 109 ${get('109')} (${J(lines)})`);
    const btn = await own.evaluate('[...document.querySelectorAll("main button")].find((b) => /period has not ended|File this return/.test(b.textContent))?.textContent.trim()');
    if (!/period has not ended/.test(btn || '') && today.slice(8) !== '01') throw new Error(`file button: ${btn}`);
    await noStray(own, 'Tax');
    await own.shot('l18-tax-preview');
    return `105 ${get('105')}, 108 ${get('108')}, 109 ${get('109')}`;
  });

  await step('phone width (390 px): no screen scrolls sideways', async () => {
    await own.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    const out = [];
    const views = [
      ['#/ledger', 'main .lg-kpis'],
      [`#/ledger/reports?r=tb&asOf=${today}`, 'main .lg-report table'],
      [`#/ledger/reports?r=pl&from=${first}&to=${today}`, 'main .lg-report table'],
      [`#/ledger/reports?r=bs&asOf=${today}`, 'main .lg-report table'],
      [`#/ledger/reports?r=account&account=${(await row("SELECT id FROM gl_accounts WHERE tenant_id = $1 AND key = 'ar'", [tg]))[0].id}&from=${first}&to=${today}`, 'main .lg-report table'],
      ['#/ledger/journal', 'main .lg-entry'],
      ['#/ledger/accounts', 'main .lg-chart'],
      ['#/ledger/setup', 'main .lg-steps'],
      ['#/ledger/pay', 'main .lg-kpis'],
      ['#/ledger/bank', 'main .ios-row'],
      ['#/ledger/tax', 'main select[name=kind]'],
    ];
    const bad = [];
    for (const [hash, ready] of views) {
      await own.goto(`/${hash}`);
      await own.waitFor(`!!document.querySelector(${J(ready)})`, hash);
      await settled(own, hash);
      await sleep(250);
      const m = await own.evaluate('({ sw: document.documentElement.scrollWidth, w: innerWidth })');
      out.push(`${hash.split('?')[0]}${hash.includes('r=') ? `(${/r=(\w+)/.exec(hash)[1]})` : ''} ${m.sw}/${m.w}`);
      if (m.sw > m.w + 1) { bad.push(`${hash}: ${m.sw} > ${m.w}`); await own.shot(`l-phone-overflow-${bad.length}`); }
    }
    // The open journal entry and the entry sheet too.
    await own.goto('/#/ledger/journal');
    await own.waitFor('!!document.querySelector("main .lg-entry")', 'journal');
    await own.evaluate('document.querySelector("main .lg-entry .lg-entry-head").click(); true');
    await sleep(200);
    let m = await own.evaluate('({ sw: document.documentElement.scrollWidth, w: innerWidth })');
    if (m.sw > m.w + 1) bad.push(`open entry: ${m.sw} > ${m.w}`);
    await own.click('New journal entry', 'main');
    await own.waitFor('document.querySelectorAll("[role=dialog] .lg-line").length === 2', 'the entry sheet');
    await sleep(400);
    m = await own.evaluate('({ sw: document.documentElement.scrollWidth, w: innerWidth, sheet: (() => { const b = document.querySelector("[role=dialog] .sheet-body"); return b ? b.scrollWidth - b.clientWidth : 0; })() })');
    await own.shot('l12-phone-entry-sheet');
    if (m.sw > m.w + 1 || m.sheet > 1) bad.push(`entry sheet: page ${m.sw}/${m.w}, sheet body overflows by ${m.sheet}`);
    await own.click('Cancel', '[role=dialog]');
    await own.goto('/#/ledger');
    await own.waitFor('!!document.querySelector("main .lg-kpis")', 'overview');
    await own.shot('l13-phone-overview');
    if (bad.length) throw new Error(bad.join('; '));
    return out.join(', ');
  });
} catch {
  exitCode = 1;
} finally {
  const all = [];
  for (const p of pages) {
    const errs = p.consoleLines.filter((l) => /^\[(error|exception|assert)\]/.test(l)
      || (/^\[log:error\]/.test(l) && !/api\/v1\/(me|auth\/providers)/.test(l) && !/Failed to load resource.*403/.test(l)));
    all.push(...errs.map((l) => `${p.name}: ${l}`));
  }
  results.push({ name: 'no browser console errors or uncaught exceptions', ok: !all.length, ms: 0, detail: all.length ? `${all.length} errors` : '' });
  writeFileSync(join(SCRATCH, 'ledger-e2e-results.json'), J({ results, console: pages.map((p) => ({ name: p.name, lines: p.consoleLines.slice(-80) })) }, null, 2));
  console.log('\n==== results ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms} ms)${r.detail ? `\n      ${r.detail}` : ''}`);
  console.log(`browser console errors: ${all.length}`);
  for (const e of all.slice(0, 20)) console.log('   ', e.slice(0, 300));
  console.log(`scratch: ${SCRATCH}`);
  if (all.length) exitCode = 1;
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
