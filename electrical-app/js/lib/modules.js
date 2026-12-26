// Module switches: which parts of the app a company uses (Settings → Modules), separate from
// what its plan includes (plans.js). Stored as settings.modules = { [switchId]: boolean }.
//
//  - settings.modules missing (companies from before switches, the demo): everything is on.
//  - a switch missing from the object (one added later): its `core` default.
//
// A switch that is off hides its screens everywhere (rail, wheel, dashboard, links, bell,
// onboarding). Nothing is deleted: turning it back on brings every record back. The server
// refuses writes into a turned-off module's collections (module_turned_off) and never hides
// existing data from reads. Pure: shared by the PWA and the server (server/src/services/modules.js).

/** Groups in Settings → Modules, in order. */
export const SWITCH_GROUPS = [
  { id: 'work', label: 'Jobs and the field' },
  { id: 'money', label: 'Money' },
  { id: 'people', label: 'People and safety' },
  { id: 'sales', label: 'Sales' },
  { id: 'office', label: 'Office & project admin' },
  { id: 'extras', label: 'Extras' },
];

/**
 * Every switch. `modules` are the screens (module ids in modules/index.js) it shows; `core`
 * is on for a new company. `needs` names a switch it depends on (shown, not enforced).
 */
export const SWITCHES = [
  { id: 'schedule', group: 'work', label: 'Schedule', desc: 'Who is on which job, day by day.', modules: ['schedule'], core: true },
  { id: 'files', group: 'work', label: 'Files', desc: 'Every document in folders by customer and job. Import or share a file into the app and the AI files it.', modules: ['files'], core: true },
  { id: 'drawings', group: 'work', label: 'Drawings', desc: 'Plans, markup and takeoff on an endless canvas.', modules: ['drawings'], core: true },
  { id: 'materials', group: 'work', label: 'Material requests', desc: 'Crew ask for material; the office gets one list a day.', modules: ['materials'], core: true },
  { id: 'calcs', group: 'work', label: 'Code calculators', desc: 'Voltage drop, conductor sizing, box fill and more.', modules: ['calcs'], core: true },
  { id: 'workplan', group: 'work', label: 'Work plans', desc: 'Daily task lists, My day, the morning meeting and crew KPIs.', modules: ['workplan', 'today'] },
  { id: 'wireruns', group: 'work', label: 'Wire runs', desc: 'Measured runs with allowances, pushed to estimates.', modules: ['wireruns'] },
  { id: 'panels', group: 'work', label: 'Panel schedules', desc: 'Circuits, loads and printable directories.', modules: ['panels'] },
  { id: 'controlpanels', group: 'work', label: 'Control panels', desc: 'Industrial control-panel builds: BOM, I/O list, wiring and nameplate schedules, printable package.', modules: ['controlpanels'] },
  { id: 'bending', group: 'work', label: 'Pipe bending', desc: 'Offsets, saddles and kicks with marks.', modules: ['bending'] },
  { id: 'measure', group: 'work', label: 'AR tape measure', desc: 'Measure a real-world length with the camera (AR), then save it with a label and tie it to a job.', modules: ['measure'] },
  { id: 'tickets', group: 'work', label: 'Field tickets', desc: 'Signed extra work and T&M tickets on the phone, priced by the office.', modules: ['tickets'], core: true },
  { id: 'walkthroughs', group: 'work', label: 'Site walkthroughs', desc: 'Record a video+audio walk of the job site, grab photos as you go, transcribe and organise them.', modules: ['walkthroughs'], core: true },
  { id: 'service', group: 'work', label: 'Service agreements', desc: 'Recurring maintenance contracts and a per-site registry of the gear you look after.', modules: ['service'], core: true },
  { id: 'memberships', group: 'work', label: 'Service plans / memberships', desc: 'Recurring plans you sell to homeowners — an annual safety plan, priority service, a member discount — billed monthly or yearly through Stripe.', modules: ['memberships'] },
  { id: 'testing', group: 'work', label: 'Test & commissioning', desc: 'Record megger, bonding, GFCI trip and torque readings with pass/fail and the instrument used.', modules: ['testing'], core: true },
  { id: 'punchlist', group: 'work', label: 'Punch list', desc: 'Track end-of-job deficiencies by area, trade and severity, with photos and a printable report.', modules: ['punchlist'] },
  { id: 'dailylog', group: 'work', label: 'Daily log', desc: 'A site diary: one entry per job per day with weather, crew on site, deliveries and delays.', modules: ['dailylog'] },
  { id: 'faverification', group: 'work', label: 'Fire-alarm verification', desc: 'CAN/ULC S537 fire-alarm verifications: a device-by-device checklist, the standby-battery check and a printable certificate.', modules: ['faverification'] },
  { id: 'irinspection', group: 'work', label: 'Thermal / IR inspection', desc: 'Infrared surveys of panels and gear: hot spots with ΔT and severity, thermal + visible photos, a printable report.', modules: ['irinspection'] },
  { id: 'rfis', group: 'office', label: 'RFI log', desc: 'Requests for information to the GC or engineer, tracked by job and status with a printable RFI and register.', modules: ['rfis'] },
  { id: 'submittals', group: 'office', label: 'Submittal log', desc: 'Shop drawings and product data through the review cycle, with a printable submittal register.', modules: ['submittals'] },
  { id: 'drawingrevisions', group: 'office', label: 'Drawing register', desc: 'The current revision of each construction drawing, superseded history and a printable transmittal.', modules: ['drawingrevisions'] },
  { id: 'procurement', group: 'office', label: 'Procurement / long-lead log', desc: 'Long-lead gear tracked from order to delivery, with at-risk flags and a printable log.', modules: ['procurement'] },
  { id: 'estimates', group: 'money', label: 'Estimates', desc: 'Quotes from the price book and drawing takeoffs.', modules: ['estimates'], core: true },
  { id: 'assemblies', group: 'money', label: 'Assembly estimating', desc: 'Reusable kits (material + labour units) you count to build a quote fast.', modules: ['assemblies'], core: true },
  { id: 'invoices', group: 'money', label: 'Invoices', desc: 'Billing, payments and what is owed.', modules: ['invoices'], core: true },
  { id: 'getpaid', group: 'money', label: 'Get paid (close-out flow)', desc: 'One guided flow per job: quote → customer signature → invoice → take payment, so a tech closes and collects on site.', modules: ['getpaid'] },
  { id: 'pricebook', group: 'money', label: 'Price book', desc: 'Your items with cost and sell prices.', modules: [], core: true },
  { id: 'shelf', group: 'work', label: 'Shelf stock', desc: 'What is in the shop, on which shelf, what it is worth, and a shopping list. Fills itself from your supplier invoices.', modules: ['shelf'], core: true },
  { id: 'toolbox', group: 'work', label: 'Toolbox', desc: 'Every tool with its serial number and warranty, and which job or person has it.', modules: ['toolbox'], core: true },
  { id: 'inventory', group: 'money', label: 'Van stock and counts', desc: 'For shops with vans: every stock move, count sheets, stock by van and its value on any day.', modules: [] },
  { id: 'pricelists', group: 'money', label: 'Supplier price lists', desc: 'Import a distributor price file (EECOL, Westburne) to update your price-book costs.', modules: ['pricelists'], core: true },
  { id: 'parts', group: 'money', label: 'Parts & prices', desc: 'Drop in any supplier’s invoice: it is split into parts, with every price you paid and the job each part went to.', modules: ['parts'], core: true },
  { id: 'purchasing', group: 'money', label: 'Purchasing', desc: 'Suppliers, bills, receipts and purchase orders.', modules: ['purchasing'] },
  { id: 'reports', group: 'money', label: 'Job costing and reports', desc: 'Job profit, truck rates, break-even, RST self-assessment and WIP.', modules: ['reports'], core: true },
  { id: 'monthend', group: 'money', label: 'Month-end', desc: 'The month-end cutoff export for your accountant and inventory valuation.', modules: ['monthend'] },
  { id: 'time', group: 'people', label: 'Time clock', desc: 'Clock in and out against jobs; weekly timesheets.', modules: ['time'], core: true },
  { id: 'employees', group: 'people', label: 'Employees', desc: 'Crew records, licences and pay rates.', modules: ['employees'], core: true },
  { id: 'labour', group: 'people', label: 'Labour levels & apprentice hours', desc: 'Crew levels with cost, charge and productivity; assembly time by level; apprentice hours by level and ratio.', modules: ['labour'], core: true },
  { id: 'safety', group: 'people', label: 'Safety', desc: 'Hazard assessments, toolbox talks and incidents.', modules: ['safety'], core: true },
  { id: 'sops', group: 'people', label: 'SOPs', desc: 'Procedures the crew read and sign.', modules: ['sops'] },
  { id: 'compliance', group: 'people', label: 'Permits and compliance', desc: 'Permits, inspections and certifications.', modules: ['compliance'] },
  { id: 'clients', group: 'sales', label: 'Clients', desc: 'Customer list with jobs and balances.', modules: ['clients'], core: true },
  { id: 'leads', group: 'sales', label: 'Leads', desc: 'A pipeline for enquiries before they become jobs.', modules: ['leads'] },
  { id: 'sequences', group: 'sales', label: 'Follow-ups', desc: 'Automatic follow-up emails and texts.', modules: ['sequences'], needs: 'leads' },
  { id: 'booking', group: 'sales', label: 'Online booking', desc: 'A public, embeddable booking form and an in-app inbox for incoming service requests.', modules: ['servicerequests'] },
  { id: 'assistant', group: 'extras', label: 'AI assistant', desc: 'Drafts estimates and answers code questions.', modules: ['assistant'] },
  { id: 'integrations', group: 'extras', label: 'Integrations', desc: 'Card payments, email and texts from your own accounts.', modules: ['integrations'], core: true },
  // No screen of its own: the Security screen (access and the company audit log) is always there for
  // owners; this switch only adds its Audits tab (security.js).
  { id: 'security', group: 'extras', label: 'Security checklist', desc: 'Device and account checks for the office.', modules: [] },
];

export const SWITCH_BY_ID = Object.fromEntries(SWITCHES.map((s) => [s.id, s]));

/** Module ids no switch can turn off (the shell, settings and the job list everything hangs off). */
export const ALWAYS_ON = ['dashboard', 'jobs', 'settings', 'billing', 'help', 'notifications', 'onboarding', 'account', 'import', 'developer', 'mcp', 'books', 'ledger'];

/** Switches that show a module. The Inventory screen holds the price book and the stock. */
const MODULE_SWITCHES = { inventory: ['pricebook', 'inventory'], kpis: ['workplan'] };
for (const s of SWITCHES) for (const m of s.modules) (MODULE_SWITCHES[m] ||= []).push(s.id);

/** Presets in Settings → Modules. */
export const PRESETS = {
  core: { label: 'Recommended', desc: 'What most shops use every week.', on: SWITCHES.filter((s) => s.core).map((s) => s.id) },
  simple: { label: 'Simple mode', desc: 'Jobs, schedule, time, drawings, estimates and invoices only.', on: ['schedule', 'time', 'drawings', 'estimates', 'invoices'] },
  parts: { label: 'Parts and job costs only', desc: 'Supplier invoices in, prices, shelf stock, tools, job costs and customer invoices out. Jobs, price book and nothing else.', on: ['parts', 'shelf', 'toolbox', 'pricebook', 'clients', 'invoices', 'integrations'] },
  all: { label: 'Everything', desc: 'Every module your plan includes.', on: SWITCHES.map((s) => s.id) },
};

/** A full { id: boolean } map for a preset. */
export function presetModules(preset) {
  const on = new Set(PRESETS[preset]?.on || PRESETS.core.on);
  return Object.fromEntries(SWITCHES.map((s) => [s.id, on.has(s.id)]));
}

/** New companies start with the recommended set (store.js DEFAULT_SETTINGS). */
export const DEFAULT_MODULES = presetModules('core');

/** Is a switch on? `settings` is the company settings record (or anything with `.modules`). */
export function switchOn(settings, id) {
  const m = settings?.modules;
  const sw = SWITCH_BY_ID[id];
  if (!sw || !m || typeof m !== 'object') return true;
  if (Object.hasOwn(m, id)) return m[id] !== false;
  return Boolean(sw.core);
}

/** Is a screen (module id) on? A screen two switches show is on when either is. */
export function moduleOn(settings, moduleId) {
  if (!moduleId || ALWAYS_ON.includes(moduleId)) return true;
  const sws = MODULE_SWITCHES[moduleId];
  if (!sws) return true;
  return sws.some((id) => switchOn(settings, id));
}

/** The module an app link points at: '#/invoices/abc?x=1' -> 'invoices'. Null for other links. */
export function hrefModule(href) {
  const m = /^#\/?([A-Za-z0-9_-]+)/.exec(String(href || ''));
  return m ? m[1] : null;
}

/** Is an app link's target on? Links that are not app routes always are. */
export const linkOn = (settings, href) => moduleOn(settings, hrefModule(href));

/** The full map to store: every switch with its current value, after `patch`. */
export function nextModules(settings, patch = {}) {
  const out = Object.fromEntries(SWITCHES.map((s) => [s.id, switchOn(settings, s.id)]));
  for (const [k, v] of Object.entries(patch)) if (SWITCH_BY_ID[k]) out[k] = Boolean(v);
  return out;
}

/** Which preset the map matches, or 'custom'. */
export function presetOf(settings) {
  const cur = nextModules(settings);
  for (const [id, p] of Object.entries(PRESETS)) {
    const on = new Set(p.on);
    if (SWITCHES.every((s) => cur[s.id] === on.has(s.id))) return id;
  }
  return 'custom';
}

/**
 * The switch(es) that own each collection: a write needs one of them on. Collections not listed
 * (clients, jobs, settings, employees, outbox, auditLog) are shared by many screens and always
 * writable. Mirrors COLLECTION_FEATURES in server/src/services/entitlements.js.
 */
export const COLLECTION_SWITCHES = {
  leads: ['leads'],
  sequences: ['sequences'],
  enrolments: ['sequences'],
  schedule: ['schedule'],
  estimates: ['estimates'],
  assemblies: ['assemblies'],
  invoices: ['invoices'],
  payments: ['invoices'],
  items: ['pricebook', 'inventory', 'parts', 'shelf'],
  locations: ['inventory', 'shelf'],
  stockMoves: ['inventory', 'shelf'],
  shopList: ['shelf'],
  tools: ['toolbox'],
  toolMoves: ['toolbox'],
  timeEntries: ['time'],
  drawings: ['drawings'],
  wireRuns: ['wireruns'],
  bends: ['bending'],
  benderProfiles: ['bending'],
  panels: ['panels'],
  controlPanels: ['controlpanels'],
  walkthroughs: ['walkthroughs'],
  serviceAgreements: ['service'],
  assets: ['service'],
  serviceMemberships: ['memberships'],
  measurements: ['measure'],
  photoRequirements: ['files'],
  commissioningTests: ['testing'],
  punchItems: ['punchlist'],
  dailyLogs: ['dailylog'],
  faVerifications: ['faverification'],
  irInspections: ['irinspection'],
  rfis: ['rfis'],
  submittals: ['submittals'],
  drawingRevisions: ['drawingrevisions'],
  procurementItems: ['procurement'],
  sops: ['sops'],
  permits: ['compliance'],
  inspections: ['compliance'],
  certifications: ['compliance', 'employees'],
  checklists: ['compliance', 'security'],
  flhas: ['safety'],
  toolboxTalks: ['safety'],
  incidents: ['safety'],
  correctiveActions: ['safety'],
  safetyInspections: ['safety'],
  siteOrientations: ['safety'],
  jobSafety: ['safety'],
  workPlans: ['workplan'],
  workTasks: ['workplan'],
  taskTemplates: ['workplan'],
  huddles: ['workplan'],
  materialRequests: ['materials'],
  locationPoints: ['time'],
  locationConsents: ['time'],
  vendors: ['purchasing', 'parts'],
  priceHistory: ['parts'],
  bills: ['purchasing', 'parts'],
  purchaseOrders: ['purchasing'],
  // Release 1 (docs/releases/r1-get-paid.md 2.2). Cost codes, company rules and signatures are shared
  // by many screens and always writable.
  payrollRuns: ['time'],
  fieldTickets: ['tickets'],
  equipment: ['reports', 'inventory', 'time'],
  equipmentUse: ['reports', 'tickets'],
  stockCounts: ['inventory'],
};

/** The switch that blocks a write to `coll`, or null when the write is allowed. */
export function blockingSwitch(settings, coll) {
  const sws = COLLECTION_SWITCHES[coll];
  if (!sws || sws.some((id) => switchOn(settings, id))) return null;
  return sws[0];
}

/** "Invoices is turned off for this company…" for a switch id. */
export function turnedOffMessage(id) {
  const label = SWITCH_BY_ID[id]?.label || id;
  return `${label} is turned off for this company. An owner or admin can turn it back on in Settings → Modules.`;
}
