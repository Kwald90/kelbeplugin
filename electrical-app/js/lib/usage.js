// How people use the app, the shared half (docs/modules/activity.md). Pure: the app cleans what it sends with
// this, the API cleans it again, and HQ's activity pages are built from it. Nothing here keeps what somebody
// typed, a record's name or an amount.

export const KINDS = Object.freeze(['open', 'away', 'back', 'press', 'error', 'crash', 'blocked', 'rage', 'nothing']);
export const MAX_EVENTS = 3000; // in one visit
export const KEEP_DAYS = 90;
const DETAIL_MAX = 120;
const MIN = 60_000;

/** Screen names for people, by module id (tests/usage.test.mjs checks that every module has one). */
export const SCREENS = Object.freeze({
  account: 'Account', more: 'More', assemblies: 'Assemblies', assistant: 'Assistant', bending: 'Pipe bending', billing: 'Billing', books: 'Books',
  calcs: 'Calculators', clients: 'Customers', compliance: 'Compliance', connectors: 'Connected apps', mcp: 'Connected apps', controlpanels: 'Control panels',
  dailylog: 'Daily log', dashboard: 'Dashboard', developer: 'Developer & API keys', drawingrevisions: 'Drawing register', drawings: 'Plans & drawings',
  employees: 'Employees', estimates: 'Estimates', faverification: 'Fire-alarm verification', files: 'Files', getpaid: 'Get paid', help: 'Help',
  import: 'Import & export', integrations: 'Integrations', inventory: 'Inventory', invoices: 'Invoices', irinspection: 'Thermal / IR inspection', jobs: 'Jobs',
  labour: 'Labour & rates', leads: 'Leads & funnels', ledger: 'Accounting', materials: 'Material requests', measure: 'AR tape', memberships: 'Service plans',
  monthend: 'Month-end', notifications: 'Notifications', onboarding: 'Set-up checklist', panels: 'Panel schedules', parts: 'Parts & prices',
  pricelists: 'Price lists', procurement: 'Procurement', punchlist: 'Punch list', purchasing: 'Purchasing', quickbooks: 'QuickBooks', reports: 'Job costing',
  rfis: 'RFIs', safety: 'Safety', schedule: 'Schedule', security: 'Security audit', sequences: 'Sequences', service: 'Service',
  servicerequests: 'Service requests', settings: 'Settings', shelf: 'Shelf stock', sops: 'SOPs', submittals: 'Submittals', testing: 'Testing', tickets: 'Field tickets',
  time: 'Time clock', today: 'Today', toolbox: 'Toolbox', walkthroughs: 'Walkthroughs', wireruns: 'Wire runs', workplan: 'Work plans',
});

// Capitals in the middle of a sentence are names of people, companies and places, except these.
const PRODUCT = new Set(['Fishtape', 'QuickBooks', 'Excel', 'Google', 'Microsoft', 'Stripe', 'Settings', 'Account', 'Parts', 'Books', 'Chrome', 'Edge', 'I']);
const PLAIN = new Set(['open', 'add', 'pick', 'save', 'delete', 'remove', 'can’t', "can't", 'couldn’t', "couldn't", 'could', 'cannot', 'choose', 'enter', 'type', 'send', 'email', 'print', 'the', 'this', 'that', 'no', 'not', 'try', 'give', 'use', 'your', 'file', 'invoice', 'new', 'too', 'only', 'write', 'make', 'bill', 'view', 'show', 'move', 'copy', 'undo', 'close', 'back', 'edit', 'done', 'mark']);
const properName = (w, at, all) => (/(?:^|[.:!?]\s+|…\s*[.:]\s*)$/.test(all.slice(0, at)) || PRODUCT.has(w) || /^\p{Lu}{2,6}$/u.test(w) ? w : '…');

/**
 * A label or message with everything that could be somebody's data taken out: addresses, links, file names,
 * anything in quotes, every word with a digit in it, and names (capitals in the middle of a sentence). Null when nothing is left.
 */
export function cleanText(s, max = DETAIL_MAX) {
  const t = String(s ?? '').slice(0, 1000)
    .replace(/[“"][^”"]*[”"]|‘[^’]*’|(?<!\w)'[^']*'(?!\w)/g, '…')
    .replace(/\S+@\S+/g, '…')
    .replace(/\b(?:https?|capacitor|file|blob):\S+/gi, '…')
    .replace(/[^\s/\\]*\.(?:pdf|xls[xmb]?|csv|docx?|png|jpe?g|heic|webp|gif|txt|json|zip|dwg|dxf|webm|mp4|mov)\b/gi, '…')
    .replace(/\S*\d\S*/g, '…')
    .replace(/\p{Lu}[\p{L}’'-]*/gu, properName)
    .replace(/^\s*(\p{Lu}[\p{L}’'-]*)(?=\s…)/u, (w, first) => (PLAIN.has(first.toLowerCase()) ? w : '…'))
    .replace(/\s+/g, ' ').replace(/…(?:[\s,.:]*…)+/g, '…').trim();
  if (!/\p{L}/u.test(t)) return null;
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const WORD = /^[a-z][a-z-]{1,23}$/;
/**
 * The screen an address is on, without the record: jobs/3f2a… is "jobs/one", parts/prices stays, and a tab
 * is ":tab". Only the first part after the screen may be a word; whatever follows could be a name.
 */
export function screenKey(id, params = [], query = {}) {
  if (!WORD.test(String(id || ''))) return null;
  const first = params[0] == null ? '' : WORD.test(params[0]) ? `/${params[0]}` : '/one';
  const tab = WORD.test(String(query.tab || '')) ? `:${query.tab}` : '';
  return `${id}${first}${params.length > 1 ? '/one' : ''}${tab}`;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const moduleOf = (key) => String(key || '').split(/[/:]/)[0];
/** "Parts & prices, prices", "Jobs, one record". */
export function screenName(key) {
  if (!key) return 'Unknown screen';
  if (key === 'signin') return 'Signing in';
  const [path, tab] = String(key).split(':'), [id, ...rest] = path.split('/');
  const words = [...rest.map((r) => (r === 'one' ? 'one record' : r.replace(/-/g, ' '))), ...(tab ? [tab.replace(/-/g, ' ')] : [])];
  return [SCREENS[id] || cap(id), ...words].join(', ');
}

/** A batch from the app, made safe to store; null when there is nothing usable in it. */
export function cleanBatch(b) {
  const events = [];
  for (const e of Array.isArray(b?.events) ? b.events : []) {
    if (!KINDS.includes(e?.k) || !Number.isInteger(e.n) || e.n < 0 || e.n >= MAX_EVENTS) continue;
    const s = /^[a-z][a-z/:-]{0,79}$/.test(e.s || '') ? e.s : null;
    if (e.k === 'open' && !s) continue;
    events.push({ n: e.n, ago: Math.round(Math.min(Math.max(Number(e.ago) || 0, 0), 12 * 60 * MIN)), k: e.k, s, d: cleanText(e.d) });
  }
  if (!events.length) return null;
  const can = [...new Set((Array.isArray(b.can) ? b.can : []).filter((x) => Object.hasOwn(SCREENS, x)))].slice(0, 100);
  return { visit: b.visit, device: ['computer', 'tablet', 'phone'].includes(b.device) ? b.device : 'computer', native: b.native === true, can, events };
}

// ---------- reading it back ----------

const BLOCKED = { role: 'their role can’t open it', off: 'the company has it turned off', plan: 'it isn’t in the company’s plan' };
const ms = (v) => new Date(v).getTime();

/** Names for what the audit log calls an action: "Added a drawing: Untitled plan". */
export function savedText({ action, collection, summary }) {
  const what = String(collection || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const verb = { 'record.create': 'Added to', 'record.update': 'Changed', 'record.delete': 'Deleted from', 'record.restore': 'Put back in' }[action];
  if (verb) return `${verb} ${what || 'records'}${summary ? `: ${summary}` : ''}`;
  return summary || action;
}
/** Saves that are the app's own bookkeeping, not something the person set out to do. */
const QUIET = new Set(['user.prefs']);
/** Written down in the audit log, but nothing was saved. */
const SIGNS = { 'auth.login': 'Signed in', 'auth.logout': 'Signed out', 'auth.mfa_verified': 'Passed two-step sign-in', 'auth.mfa_enrolled': 'Turned on two-step sign-in', 'auth.password_reset': 'Set a password', 'auth.password_changed': 'Changed their password', 'location.live.view': 'Looked at the live map' };
/** Couldn't get in. */
const LOCKED_OUT = { 'auth.login_failed': 'Wrong password', 'auth.mfa_failed': 'Wrong two-step code' };

/**
 * One visit, told in order, with the places the person seems to have been stuck.
 * @param {{ id, startedAt, lastAt, device, native, can }} visit
 * @param {{ at, kind, screen, detail }[]} events
 * @param {{ at, action, collection, summary }[]} saves  this person's audit rows during the visit
 */
export function visitReport(visit, events, saves = []) {
  const rows = [...events.map((e) => ({ ...e, t: ms(e.at) })), ...saves.filter((s) => !QUIET.has(s.action)).map((s) => ({ ...s, kind: 'save', t: ms(s.at) }))].sort((a, b) => a.t - b.t);
  const start = Math.min(ms(visit.startedAt), rows[0]?.t ?? Infinity), end = Math.max(ms(visit.lastAt), rows.at(-1)?.t ?? 0);
  const steps = [], screens = new Map(), stuck = [];
  let open = null, away = false, prev = start, activeMs = 0;
  const flag = (kind, at, screen, text) => {
    const same = stuck.find((s) => s.kind === kind && s.screen === screen && s.text === text);
    if (same) same.times++; else stuck.push({ kind, at: new Date(at).toISOString(), screen, text, times: 1 });
  };
  const spend = (to) => {
    // A window left open is not somebody reading: at most 10 minutes between two signs of life.
    const d = away ? 0 : Math.min(Math.max(to - prev, 0), 10 * MIN);
    activeMs += d;
    if (open) { open.ms += d; const s = screens.get(open.screen); s.ms += d; }
    prev = to;
  };
  const leave = () => {
    if (open && open.ms >= 5 * MIN && !open.did) flag('long', open.t, open.screen, `${Math.round(open.ms / MIN)} minutes here without pressing or saving anything`);
  };
  let circle = [];
  for (const r of rows) {
    spend(r.t);
    const at = new Date(r.t).toISOString();
    if (r.kind === 'away') { away = true; continue; }
    if (r.kind === 'back') { away = false; continue; }
    away = false;
    if (r.kind === 'open') {
      leave();
      open = { type: 'open', at, t: r.t, screen: r.screen, text: screenName(r.screen), ms: 0, did: false };
      steps.push(open);
      const s = screens.get(r.screen) || { screen: r.screen, name: screenName(r.screen), times: 0, ms: 0 };
      s.times++; screens.set(r.screen, s);
      circle = [...circle.filter((c) => r.t - c.t < 3 * MIN), { t: r.t, screen: r.screen }];
      const again = circle.filter((c) => c.screen === r.screen);
      if (again.length >= 4) { flag('circles', again[0].t, r.screen, 'Kept coming back here within 3 minutes and saved nothing'); circle = []; }
      continue;
    }
    const screen = r.screen || open?.screen || null;
    if (r.kind === 'save' && LOCKED_OUT[r.action]) { flag('signin', r.t, 'signin', LOCKED_OUT[r.action]); steps.push({ type: 'stuck', kind: 'signin', at, screen: 'signin', text: LOCKED_OUT[r.action] }); continue; }
    if (r.kind === 'save' && (SIGNS[r.action] || String(r.action).startsWith('auth.'))) { steps.push({ type: 'sign', at, screen: null, text: SIGNS[r.action] || savedText(r) }); continue; }
    if (r.kind === 'save') { circle = []; if (open) open.did = true; steps.push({ type: 'save', at, screen, text: savedText(r) }); continue; }
    if (r.kind === 'press') { if (open) open.did = true; if (r.detail) steps.push({ type: 'press', at, screen, text: r.detail }); continue; }
    const text = r.kind === 'error' ? r.detail || 'An error message came up'
      : r.kind === 'crash' ? `The app hit a fault${r.detail ? `: ${r.detail}` : ''}`
        : r.kind === 'blocked' ? `Couldn’t open this: ${BLOCKED[r.detail] || 'no access'}`
          : r.kind === 'rage' ? `Tapped the same spot over and over${r.detail ? `: ${r.detail}` : ''}` : 'Searched and found nothing';
    flag(r.kind, r.t, screen, text);
    steps.push({ type: 'stuck', kind: r.kind, at, screen, text });
  }
  spend(end); leave();
  stuck.sort((a, b) => a.at.localeCompare(b.at));
  return {
    id: visit.id || null, tracked: Boolean(visit.id), startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString(),
    device: visit.device || null, native: Boolean(visit.native), activeMs, saves: steps.filter((s) => s.type === 'save').length,
    screens: [...screens.values()].sort((a, b) => b.ms - a.ms), stuck,
    steps: steps.map(({ t, did, ...s }) => s),
  };
}

/**
 * Every visit a person made: the ones the app recorded, each with what was saved during it, and older ones
 * put together from the audit log alone (saves less than half an hour apart are one visit).
 */
export function visitsOf(visits, events, audit) {
  const byVisit = new Map(visits.map((v) => [v.id, { v, events: [], saves: [] }]));
  for (const e of events) byVisit.get(e.visitId)?.events.push(e);
  const left = [];
  const spans = [...byVisit.values()].map((b) => ({ b, from: ms(b.v.startedAt) - 2 * MIN, to: ms(b.v.lastAt) + 2 * MIN }));
  for (const a of audit) { const hit = spans.find((s) => ms(a.at) >= s.from && ms(a.at) <= s.to); if (hit) hit.b.saves.push(a); else left.push(a); }
  const out = [...byVisit.values()].map((b) => visitReport(b.v, b.events, b.saves));
  let run = [];
  const close = () => { if (run.length) out.push(visitReport({ startedAt: run[0].at, lastAt: run.at(-1).at }, [], run)); run = []; };
  for (const a of left.sort((x, y) => ms(x.at) - ms(y.at))) { if (run.length && ms(a.at) - ms(run.at(-1).at) > 30 * MIN) close(); run.push(a); }
  close();
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** Screens a person could open and which of them they never did, from the latest visit's list. */
export function reach(visits, reports) {
  const latest = [...visits].sort((a, b) => ms(b.lastAt) - ms(a.lastAt))[0];
  const seen = new Set(reports.flatMap((r) => r.screens.map((s) => moduleOf(s.screen))));
  const name = (id) => ({ id, name: SCREENS[id] || cap(id) });
  const can = latest?.can || [];
  return { can: can.map(name), opened: can.filter((id) => seen.has(id)).map(name), never: can.filter((id) => !seen.has(id)).map(name) };
}
