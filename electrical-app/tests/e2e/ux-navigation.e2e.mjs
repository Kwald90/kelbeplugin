// Demo-only navigation smoke; no API, credentials or database dependencies.
// Desktop: labelled sidebar. Phones: tab bar (Today, Jobs, Time, Files, More), More screen, job
// sections, bottom sheets, top banners and the Today status card with its one big action.
// node electrical-app/tests/e2e/ux-navigation.e2e.mjs [artifact directory]
// CHROME_PATH can override the local Chrome binary. Screenshots stay outside the repo by default.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = process.argv[2] || mkdtempSync(join(tmpdir(), 'fishtape-ux-nav-'));
mkdirSync(artifacts, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname.startsWith('/api/')) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":"not_signed_in"}'); }
  const file = resolve(app, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
  if (!file.startsWith(app + sep)) { res.writeHead(403); return res.end(); }
  // Read before writing the status: a missing file (an optional dynamic import) is a clean 404.
  try { const body = readFileSync(file); res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = join(artifacts, 'chrome-profile');
const chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws;
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) { await sleep(100); try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { /* starting */ } }
  assert.ok(port, 'Chrome starts');
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0;
  const pending = new Map(), errors = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  const evaluate = async (expression) => {
    const r = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const wait = async (expression) => { for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await sleep(100); } throw new Error(`Timed out: ${expression}`); };
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const shot = async (name) => { await sleep(250); const { data } = await page('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(artifacts, `${name}.png`), Buffer.from(data, 'base64')); };
  await page('Runtime.enable'); await page('Page.enable');
  await page('Network.enable'); await page('Network.setBypassServiceWorker', { bypass: true });
  await page('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await page('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('ft.mode','demo');localStorage.setItem('ft.units','metric');" });
  await page('Page.navigate', { url: origin });
  await wait("!!document.querySelector('.rail-destinations [data-mod=jobs]')");
  assert.equal(await evaluate("document.querySelector('.rail [data-mod=clients] .nav-label').textContent"), 'Customers');
  assert.ok(await evaluate("document.querySelector('.rail').getBoundingClientRect().width > 200"));
  await shot('desktop-expanded');
  assert.ok(await evaluate("document.querySelector('.rail .notify-bell').getBoundingClientRect().bottom <= document.querySelector('.rail-destinations').getBoundingClientRect().top + 1"), 'the bell is at the top of the sidebar');
  assert.ok(await evaluate("document.querySelector('.dash-page .needs-you').getBoundingClientRect().top < document.querySelector('.dash-page .status-card').getBoundingClientRect().top"), 'the dashboard starts with what needs you');
  await click('.rail-collapse');
  assert.ok(await evaluate("document.querySelector('.rail').getBoundingClientRect().width < 80"));
  await page('Page.reload');
  await wait("!!document.querySelector('.app.nav-compact')");
  await shot('desktop-compact');
  await click('.rail-collapse');
  await page('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
  await evaluate("kelbe.nav('estimates/' + kelbe.store.list('estimates').find(e => e.lines?.length).id)");
  await wait("!!document.querySelector('.doc-layout')");
  assert.ok(await evaluate("document.querySelector('.main').scrollWidth <= document.querySelector('.main').clientWidth"), '1100px document fits beside labelled sidebar');
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.doc-side')).position"), 'static');
  await shot('desktop-medium-estimate');
  await page('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.ok(await evaluate("document.querySelector('.main').scrollWidth <= document.querySelector('.main').clientWidth"), 'populated desktop estimate fits');
  await shot('desktop-estimate');
  const jobId = await evaluate("kelbe.store.list('jobs').find(j => j.status === 'in-progress').id");
  await evaluate(`kelbe.nav('jobs/${jobId}')`);
  await wait("!!document.querySelector('[data-job-overview]')");
  assert.ok(await evaluate("document.querySelector('.job-exp-details summary').textContent.includes('Billing')"), 'owner can reach costing details');
  assert.ok(await evaluate("document.querySelector('.main').scrollWidth <= document.querySelector('.main').clientWidth"), 'desktop job overview fits');
  await shot('desktop-job');
  await evaluate("kelbe.nav('onboarding')");
  await wait("!!document.querySelector('#ob-essentials-title')");
  assert.ok(await evaluate("!!document.querySelector('.ob-later') && !!document.querySelector('.ob-quote-entry a')"), 'essentials, later setup and quote entry remain reachable');
  await shot('desktop-onboarding');
  await evaluate("kelbe.nav('dashboard')");
  await wait("location.hash === '#/dashboard'");
  await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  // Phones: a bottom tab bar (Today, Jobs, Time, Files, More) for every role; the sidebar is hidden.
  await wait("getComputedStyle(document.querySelector('.tabbar')).display !== 'none'");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.rail')).display"), 'none', 'sidebar hidden on phones');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.tabbar [data-tab]')].map(a=>a.dataset.tab)"), ['today', 'jobs', 'time', 'files', 'more']);
  assert.ok(await evaluate("[...document.querySelectorAll('.tabbar [data-tab]')].every(a=>a.getBoundingClientRect().height>=44 && a.getBoundingClientRect().width>=44)"), '44pt tab targets');
  assert.equal(await evaluate("document.querySelector('.tabbar [aria-current=page]').dataset.tab"), 'more', 'the dashboard is not a tab, so More is selected');
  await shot('phone-owner');
  // What needs you is the first thing on Today, counted in red, with the same number on the tab.
  await evaluate("kelbe.store.add('leads', { title: 'Hot tub hookup', contactName: 'Ann', stage: 'new', nextActionAt: '2026-01-05', valueCents: 0 }); kelbe.store.add('jobs', { number: 'J-NOTE', title: 'Garage feeder', status: 'scheduled', crewIds: [kelbe.auth.current().id] }); kelbe.nav('today')");
  await wait("location.hash === '#/today' && [...document.querySelectorAll('.needs-you [data-attention=danger]')].length > 0");
  await evaluate("document.querySelector('.needs-you [data-attention-more]')?.click()");
  await wait("[...document.querySelectorAll('.needs-you .ios-row')].some(r => r.textContent.includes('Follow up: Hot tub hookup'))");
  assert.ok(await evaluate("document.querySelector('.needs-you').getBoundingClientRect().top < document.querySelector('.status-card.field-shift').getBoundingClientRect().top"), 'needs you is above the time clock');
  assert.ok(await evaluate("(() => { const [r, g, b] = getComputedStyle(document.querySelector('.needs-you-count')).backgroundColor.match(/\\d+/g).map(Number); const d = getComputedStyle(document.querySelector('.needs-you .notify-dot')).backgroundColor.match(/\\d+/g).map(Number); return r > 150 && g < 90 && b < 90 && d[0] > 150 && d[1] < 90; })()"), 'the number and the marks are red');
  await wait("!document.querySelector('.tabbar [data-tab=today] .tab-badge').hidden && document.querySelector('.tabbar [data-tab=today] .tab-badge').textContent === document.querySelector('.needs-you-count').textContent");
  assert.ok(await evaluate("document.querySelector('.main').scrollWidth <= document.querySelector('.main').clientWidth"), 'phone Today fits');
  await shot('phone-today-all');
  await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await shot('phone-today-dark');
  await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await evaluate("document.querySelector('.needs-you [data-attention-more]')?.click()");
  await shot('phone-today');
  assert.ok(await evaluate("getComputedStyle(document.querySelector('.today .notify-nav')).display !== 'none'"), 'the bell is in the title bar');
  await evaluate("document.querySelector('.today .notify-nav').click()");
  await wait("!!document.querySelector('.sheet .notify-panel')");
  await shot('phone-bell');
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await wait("!document.querySelector('.sheet:not(.overlay-ghost)')");
  // Reading a notification takes it off the list and off the number.
  if (await evaluate("!document.querySelector('.needs-you [data-notification]') && !!document.querySelector('.needs-you [data-attention-more]')")) await evaluate("document.querySelector('.needs-you [data-attention-more]').click()");
  const note = await evaluate("document.querySelector('.needs-you [data-notification]')?.dataset.notification || null");
  assert.ok(note, 'an unread notification is on the list');
  const before = Number(await evaluate("document.querySelector('.needs-you').dataset.needsYou"));
  await evaluate("document.querySelector('.needs-you [data-notification]').closest('.ios-row-wrap').querySelector('.ios-swipe-btn').click()");
  await wait(`Number(document.querySelector('.needs-you').dataset.needsYou) === ${before - 1}`);
  // A follow-up opens its lead.
  await evaluate("[...document.querySelectorAll('.needs-you .ios-row')].find(r => r.textContent.includes('Hot tub hookup')).click()");
  await wait("location.hash.startsWith('#/leads?lead=') && !!document.querySelector('.sheet')");
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await wait("!document.querySelector('.sheet:not(.overlay-ghost)')");
  await evaluate(`kelbe.nav('jobs/${jobId}')`);
  await wait("!!document.querySelector('[data-job-overview]')");
  assert.equal(await evaluate("document.querySelector('.tabbar [aria-current=page]').dataset.tab"), 'jobs', 'a job keeps the Jobs tab selected');
  assert.ok(await evaluate("document.querySelector('.main').scrollWidth <= document.querySelector('.main').clientWidth"), 'phone job overview fits');
  assert.ok(await evaluate("!!document.querySelector('.navbar-back[href=\"#/jobs\"]')"), 'job has a back button to Jobs');
  assert.ok(await evaluate("[...document.querySelectorAll('[data-job-section]')].length >= 3 && [...document.querySelectorAll('[data-job-section]')].every(r => r.getBoundingClientRect().height >= 44)"), 'job sections are full-width rows');
  assert.ok(await evaluate("!!document.querySelector('.action-bar [data-work-on]')"), 'the job has one big action in thumb reach');
  await shot('phone-job');
  await click('[data-job-section=money]');
  await wait("location.hash.endsWith('?tab=money') && !!document.querySelector('.ops-tabs-row')");
  assert.ok(await evaluate("[...document.querySelectorAll('.ops-tabs-row .tabs button')].every(b => b.scrollWidth <= b.clientWidth)"), 'phone section tab labels fit within separate scrollable targets');
  assert.ok(await evaluate(`document.querySelector('.navbar-back').getAttribute('href') === '#/jobs/${jobId}'`), 'a section goes back to its job');
  await click('.navbar-back');
  await wait("!!document.querySelector('[data-job-overview]')");
  await evaluate("kelbe.nav('onboarding')");
  await wait("!!document.querySelector('#ob-essentials-title')");
  assert.ok(await evaluate("document.querySelector('.main').scrollWidth <= document.querySelector('.main').clientWidth"), 'phone onboarding fits');
  await shot('phone-onboarding');
  await evaluate("kelbe.nav('estimates/' + kelbe.store.list('estimates').find(e => e.lines?.length).id)");
  await wait("!!document.querySelector('.doc-layout')");
  assert.ok(await evaluate("document.querySelector('.main').scrollWidth <= document.querySelector('.main').clientWidth"), 'phone estimate has no horizontal overflow');
  await shot('phone-estimate');
  // Jobs list: search first, segments, rows with swipe actions; New job opens a bottom sheet.
  await click('.tabbar [data-tab=jobs]');
  await wait("location.hash === '#/jobs' && !!document.querySelector('.jobs-list [data-job]')");
  assert.ok(await evaluate("!!document.querySelector('.jobs-page .search-field input') && !!document.querySelector('.jobs-seg[role=radiogroup]')"), 'jobs list leads with search and segments');
  await evaluate(`[...document.querySelector('.jobs-list [data-job="${jobId}"]').closest('.ios-row-wrap').querySelectorAll('.ios-swipe-btn')].find(b => b.textContent.includes('Work on')).click()`);
  await wait(`!document.querySelector('.focus-chip').hidden || [...document.querySelectorAll('.jobs-list .ios-group-header h2')].some(h => h.textContent === 'Working on')`);
  assert.ok(await evaluate("[...document.querySelectorAll('.jobs-list .ios-group-header h2')].some(h => h.textContent === 'Working on')"), 'swipe Work on pins the job');
  assert.ok(await evaluate("document.querySelector('.toasts .toast').getBoundingClientRect().top < 120"), 'feedback arrives as a banner at the top');
  await evaluate("kelbe.nav('jobs?new=1')");
  await wait("!!document.querySelector('.sheet .sheet-grabber')");
  await sleep(500); // the sheet slides up
  assert.ok(await evaluate("(() => { const c = getComputedStyle(document.querySelector('.sheet')); const r = document.querySelector('.sheet').getBoundingClientRect(); return c.bottom === '0px' && c.left === '0px' && Math.round(r.width) === innerWidth && Math.abs(r.bottom - innerHeight) < 2; })()"), 'phone sheets come up from the bottom');
  await shot('phone-sheet');
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await wait("!document.querySelector('.sheet:not(.overlay-ghost)')");
  // More is a screen: search, then every destination in grouped lists.
  await click('.tabbar .nav-more');
  await wait("location.hash === '#/more' && !!document.querySelector('.more-navigation')");
  assert.equal(await evaluate("document.querySelector('.tabbar [aria-current=page]').dataset.tab"), 'more');
  assert.equal(await evaluate("document.querySelectorAll('.more-navigation [data-mod]').length"), await evaluate("kelbe.MODULES.filter(m=>!m.hidden&&kelbe.auth.can(m.perm)&&kelbe.moduleEnabled(m.id)).length"), 'every permitted module is reachable from More');
  await evaluate("(() => { const i = document.querySelector('.more-screen .search-field input'); i.value = 'pipe bend'; i.dispatchEvent(new Event('input')); })()");
  await wait("!!document.querySelector('.more-results a[href=\"#/bending\"]')");
  assert.equal(await evaluate("document.querySelector('.more-groups').hidden"), true, 'search replaces the groups with results');
  await evaluate("(() => { const i = document.querySelector('.more-screen .search-field input'); i.value = ''; i.dispatchEvent(new Event('input')); })()");
  await shot('phone-more');
  await click('.more-navigation [data-mod=calcs]');
  await wait("location.hash === '#/calcs'");
  assert.equal(await evaluate("document.querySelector('.tabbar .nav-more').getAttribute('aria-current')"), 'page', 'screens reached from More keep More selected');
  await click('.tabbar .nav-more');
  await wait("!!document.querySelector('.more-navigation')");
  await evaluate("[...document.querySelectorAll('.more-navigation button')].find(b=>b.textContent.includes('Switch demo user')).click()");
  await wait("!!document.querySelector('.dialog .list-row')");
  await evaluate("[...document.querySelectorAll('.dialog .list-row')].find(r=>r.textContent.includes('Priya Shah')).click()");
  await wait("kelbe.auth.role()==='electrician'");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.tabbar [data-tab]')].map(a=>a.dataset.tab)"), ['today', 'jobs', 'time', 'files', 'more']);
  await click('.tabbar [data-tab=today]');
  await wait("location.hash === '#/today'");
  await wait("!!document.querySelector('.status-card.field-shift')");
  assert.ok(await evaluate("document.querySelector('.field-day').textContent.includes('payroll')"), 'task and payroll distinction is visible');
  assert.ok(await evaluate("!!document.querySelector('.action-bar [data-primary=clock-in]')"), 'off the clock, the big action is Clock in');
  const timeBefore = await evaluate("JSON.stringify(kelbe.store.list('timeEntries'))");
  const started = await evaluate("(() => { const button = [...document.querySelectorAll('.wp-actions button')].find(b => b.textContent.trim() === 'Start task'); if (!button) return null; const id = button.closest('[data-task]').dataset.task; button.click(); return id; })()");
  if (started) {
    await sleep(150);
    assert.equal(await evaluate(`kelbe.store.get('workTasks', ${JSON.stringify(started)}).status`), 'in-progress', 'starting a task records its progress');
    assert.equal(await evaluate("JSON.stringify(kelbe.store.list('timeEntries'))"), timeBefore, 'starting a task does not change payroll time records');
  } else {
    // The demo plans weekdays; on a weekend Priya has no task today, which Today must say plainly.
    assert.ok(await evaluate("document.querySelector('.today-tasks').textContent.includes('Nothing on your list today')"), 'empty task list explains itself');
  }
  await sleep(4000); // Let task feedback clear so the review image shows the controls beneath it.
  await shot('phone-field');
  // Clock in from the big action: the status card goes live with a timer and the action becomes Clock out.
  await click('.action-bar [data-primary=clock-in]');
  // First clock-in on the device asks about location (as the time clock does); decline here.
  await wait("!!document.querySelector('[role=dialog][aria-label=\"Location while you are clocked in\"]') || document.querySelector('.status-card.field-shift')?.dataset.shift === 'work'");
  await evaluate("[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'No thanks')?.click()");
  await wait("document.querySelector('.status-card.field-shift')?.dataset.shift === 'work'");
  assert.ok(await evaluate("!!document.querySelector('.status-card.tone-live .status-timer') && !!document.querySelector('.action-bar [data-primary=clock-out]')"), 'on the clock: live status card and Clock out');
  assert.equal(await evaluate("kelbe.store.list('timeEntries', t => t.employeeId === kelbe.auth.current().id && !t.clockOut).length"), 1, 'Clock in opened one shift');
  await shot('phone-field-clocked-in');
  await click('.action-bar [data-primary=clock-out]');
  await wait("!!document.querySelector('.dialog')");
  await evaluate("[...document.querySelectorAll('.dialog .sheet-foot button')].find(b => b.textContent.trim() === 'Clock out').click()");
  await wait("document.querySelector('.status-card.field-shift')?.dataset.shift === 'off'");
  assert.equal(await evaluate("kelbe.store.list('timeEntries', t => t.employeeId === kelbe.auth.current().id && !t.clockOut).length"), 0, 'Clock out closed the shift');
  await evaluate(`kelbe.nav('jobs/${jobId}')`);
  await wait("!!document.querySelector('[data-job-overview]')");
  assert.ok(await evaluate("!document.querySelector('.job-exp-details summary').textContent.includes('Billing')"), 'field job details omit financial summary');
  assert.ok(await evaluate("!document.querySelector('[data-job-section=money]')"), 'field job has no money section');
  await shot('phone-field-job');
  await evaluate("kelbe.nav('more')");
  await wait("!!document.querySelector('.more-navigation')");
  assert.equal(await evaluate("!!document.querySelector('.more-navigation [data-mod=invoices]')"), false);
  // Exercise a settings sync update: the shell must refresh and drop turned-off modules everywhere.
  await evaluate("kelbe.store.saveSettings({modules: {drawings: false}})");
  await wait("!!document.querySelector('.more-navigation') && !document.querySelector('.more-navigation [data-mod=drawings]') && !document.querySelector('.rail [data-mod=drawings]')");
  await evaluate("kelbe.store.saveSettings({modules: null})");
  await wait("!!document.querySelector('.more-navigation [data-mod=drawings]')");
  await click('.more-navigation [data-mod=drawings]');
  await wait("location.hash === '#/drawings'");
  const drawing = await evaluate("kelbe.store.list('drawings')[0]?.id");
  assert.ok(drawing, 'demo contains a drawing');
  await evaluate(`kelbe.nav('drawings/${drawing}')`);
  await wait("document.body.classList.contains('canvas-open')");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.tabbar')).display"), 'none', 'the canvas is full screen');
  await shot('phone-canvas');
  await evaluate("kelbe.nav('today')");
  await wait("!document.body.classList.contains('canvas-open')");
  assert.notEqual(await evaluate("getComputedStyle(document.querySelector('.tabbar')).display"), 'none', 'the tab bar comes back after the canvas');
  // Pinch-zoom stays off on purpose (it strands the fixed UI in WKWebView, see index.html); the
  // page fills the safe areas and offers Reset zoom if iOS zooms anyway.
  assert.ok(await evaluate("document.querySelector('meta[name=viewport]').content.includes('viewport-fit=cover') && !!document.querySelector('.zoom-reset')"));
  assert.deepEqual(errors, [], 'no JavaScript runtime errors');
  console.log(JSON.stringify({ passed: true, artifacts, checks: ['desktop labels and collapse persistence', 'phone tab bar for every role and 44pt targets', 'all permitted modules reachable through the More screen', 'More search', 'More and Jobs active tab', 'job back button and section screens', 'jobs search, segments and swipe Work on', 'top banner feedback', 'bottom sheet on phones', 'demo role switch', 'Clock in and out from the Today action bar', 'disabled module update', 'canvas hides and restores the tab bar', 'safe-area viewport and zoom reset', 'desktop and phone job overview layout', 'phone job tab labels fit', 'field job financial summary hidden', 'onboarding essentials and quote entry', 'phone onboarding layout', 'field task start leaves payroll unchanged', 'runtime errors'] }, null, 2));
} finally {
  ws?.close(); chrome.kill(); server.closeAllConnections(); server.close();
}

