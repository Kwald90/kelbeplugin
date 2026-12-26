// Connected apps (Claude, ChatGPT and other MCP clients): the words and small decisions behind the
// consent page (js/connect.js) and the Connected apps screen (modules/connectors.js). No DOM, no network.

/** Collections grouped the way people talk about them. Order is the order on screen. */
export const AREAS = [
  { label: 'Jobs, schedule and tasks', of: ['jobs', 'schedule', 'workPlans', 'workTasks', 'taskTemplates', 'huddles', 'dailyLogs', 'punchItems', 'costCodes'] },
  { label: 'Clients and leads', of: ['clients', 'leads', 'sequences', 'enrolments', 'outbox', 'serviceAgreements', 'serviceMemberships', 'assets'] },
  { label: 'Estimates, invoices and tickets', of: ['estimates', 'invoices', 'fieldTickets', 'signatures', 'assemblies'] },
  { label: 'Payments', of: ['payments'] },
  { label: 'Price book, stock and equipment', of: ['items', 'locations', 'stockMoves', 'stockCounts', 'shopList', 'tools', 'toolMoves', 'equipment', 'equipmentUse'] },
  { label: 'Suppliers, bills and purchase orders', of: ['vendors', 'bills', 'priceHistory', 'purchaseOrders', 'materialRequests', 'procurementItems'] },
  { label: 'Crew and time', of: ['employees', 'timeEntries', 'certifications'] },
  { label: 'Payroll', of: ['payrollRuns'] },
  { label: 'Drawings, panels and tests', of: ['drawings', 'drawingRevisions', 'wireRuns', 'bends', 'benderProfiles', 'panels', 'controlPanels', 'commissioningTests', 'faVerifications', 'irInspections', 'measurements', 'walkthroughs', 'photoRequirements', 'rfis', 'submittals'] },
  { label: 'Permits, inspections and safety', of: ['permits', 'inspections', 'checklists', 'sops', 'flhas', 'toolboxTalks', 'incidents', 'correctiveActions', 'safetyInspections', 'siteOrientations', 'jobSafety'] },
  { label: 'Company settings', of: ['settings', 'rules'] },
];

/**
 * What an app could reach, area by area: { label, write }. `write` is true when it could change
 * something there. Collections nobody grouped yet still show, as "Other records".
 */
export function reachOf({ reads = [], writes = [] } = {}, access = 'read') {
  const can = new Set([...reads, ...writes]);
  const change = new Set(access === 'write' ? writes : []);
  const known = new Set(AREAS.flatMap((a) => a.of));
  const out = AREAS.filter((a) => a.of.some((c) => can.has(c))).map((a) => ({ label: a.label, write: a.of.some((c) => change.has(c)) }));
  const rest = [...can].filter((c) => !known.has(c));
  if (rest.length) out.push({ label: 'Other records', write: rest.some((c) => change.has(c)) });
  return out;
}

/** The access choices to offer: write only when the app asked for it and the person's role can change anything. */
export function accessChoices(scopes = [], company = null) {
  const out = [{ id: 'read', title: 'Read only', text: 'Look things up and run the code calculators.' }];
  if (scopes.includes('fishtape.write') && company?.writes?.length) {
    out.push({ id: 'write', title: 'Read and write', text: 'Also add and change records, and draft estimates for you to review.' });
  }
  return out;
}

const ROLE = { owner: 'Owner', admin: 'Admin', office: 'Office', foreman: 'Foreman' };
export const roleLabel = (r) => ROLE[r] || (r ? r[0].toUpperCase() + r.slice(1) : '');

/** How far to trust an app's name: { title, host, warning }. The host is where the sign-in goes. */
export function trustOf(app) {
  if (app.known && !app.local) return { title: app.name, host: app.redirectHost, warning: null };
  if (app.known) return { title: app.name, host: 'this computer', warning: 'Only continue if you just started this from an app on this computer.' };
  if (app.local) {
    return { title: app.claimedName, host: 'this computer', warning: `An app on this computer calls itself “${app.claimedName}”. Fishtape can't check that. Only continue if you just started this yourself.` };
  }
  return { title: app.redirectHost, host: app.redirectHost, warning: `This app calls itself “${app.claimedName}”. Fishtape doesn't know it. Only continue if you trust ${app.redirectHost} with your company's data.` };
}

/** "2 hours ago" style, for last used. `now` in ms. */
export function agoText(iso, now = Date.now()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return 'never';
  const min = Math.floor((now - t) / 60000);
  if (min < 2) return 'just now';
  if (min < 60) return `${min} minutes ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr === 1 ? 'an hour ago' : `${hr} hours ago`;
  const d = Math.floor(hr / 24);
  return d === 1 ? 'yesterday' : d < 60 ? `${d} days ago` : `${Math.floor(d / 30)} months ago`;
}

/** Second line of a connection in the list. */
export function connectionLine(c, now = Date.now()) {
  const access = c.access === 'write' ? 'Read and write' : 'Read only';
  const used = c.lastUsedAt ? `Used ${agoText(c.lastUsedAt, now)}` : `Connected ${agoText(c.connectedAt, now)}, not used yet`;
  return `${access} · ${used}`;
}

/** Own connections first, then everyone else's by person. */
export function splitConnections(list = []) {
  const others = new Map();
  for (const c of list) if (!c.mine) (others.get(c.person) || others.set(c.person, []).get(c.person)).push(c);
  return { mine: list.filter((c) => c.mine), others: [...others].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([person, items]) => ({ person, items })) };
}

/** Where the connect page may return to after a Google or Microsoft sign-in: our own authorize address only. */
export function returnAddress(saved, origin, now = Date.now()) {
  try {
    const { url, at } = JSON.parse(saved);
    const u = new URL(url);
    return u.origin === origin && u.pathname === '/api/oauth/authorize' && now - at < 15 * 60_000 && now >= at ? u.href : null;
  } catch { return null; }
}

/** Set-up steps per app. The names of the menus are the apps' own and may move. */
export const CONNECT_GUIDES = {
  claude: {
    title: 'Add to Claude', link: { label: 'Open Claude connectors', href: 'https://claude.ai/customize/connectors' },
    steps: ['In Claude, open Customize, then Connectors.', 'Add a custom connector and paste the address above. Name it Fishtape.', 'Choose Connect, sign in with your Fishtape login and pick what it may do.', 'In a chat, turn Fishtape on from the + menu.'],
    note: 'On Claude Team and Enterprise an owner adds the connector once, then each person connects with their own Fishtape login.',
  },
  chatgpt: {
    title: 'Add to ChatGPT', link: { label: 'Open ChatGPT plugins', href: 'https://chatgpt.com/plugins' },
    steps: ['In ChatGPT, open Plugins, choose + and then Add custom MCP server.', 'Name it Fishtape and paste the address above as the server address.', 'Choose OAuth sign-in if it asks, then create it.', 'Sign in with your Fishtape login and pick what it may do.'],
    note: 'Some ChatGPT plans and workspaces have to allow custom servers first. Ask whoever runs your workspace if the option is missing.',
  },
  other: {
    title: 'Another app',
    steps: ['Any app that supports remote MCP servers with OAuth sign-in works. Give it the address above.', 'It opens a Fishtape page where you sign in and pick what it may do.'],
    note: 'For scripts and apps without a sign-in, use an API key instead.',
  },
};
