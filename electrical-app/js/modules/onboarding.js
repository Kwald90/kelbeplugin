// Onboarding (#/onboarding): the first-week checklist for owners and admins, plus the progress
// card on the dashboard (onboardingCard) and the logo picker Settings uses (logoField).
// Each step ticks itself off from real data (settings, records, members, integrations); a step
// can be skipped, and the whole list dismissed, for the company (settings.onboarding).
// detectSteps() is pure so tests can run it in Node; nothing here imports ui.js at load time.
import { isGstHstNumber, PROVINCES } from '../lib/tax.js';
import { CODE_BOOKS } from '../lib/cec/provinces.js';
import { DEFAULT_SETTINGS } from '../store.js';
import { moduleOn, switchOn } from '../lib/modules.js';
import { hostedLink } from '../lib/booking.js';

/** Steps that belong to a module: left out while the company has it turned off. */
const STEP_MODULE = { pricebook: 'inventory', plans: 'drawings', connect: 'integrations' };

/** The module switches the residential service lane turns on in one tap. */
const RESI_SWITCHES = ['booking', 'getpaid', 'memberships'];

const DEFAULT_RATE = DEFAULT_SETTINGS.labourRateCents;
const DEFAULT_MARKUP = DEFAULT_SETTINGS.markupPct;
const FACTS_META = 'onboarding.server';

/** Facts the steps are decided from. `server` holds what only the API knows (cached). */
export function collectFacts(store, { synced = false, server = null } = {}) {
  const s = store.settings();
  return {
    settings: s,
    synced,
    items: store.count('items'),
    jobs: store.count('jobs'),
    estimates: store.count('estimates'),
    planSets: store.count('drawings', (d) => d.planSet || d.underlay),
    employees: store.count('employees', (e) => e.active !== false),
    memberships: store.count('serviceMemberships'),
    server: server || store.meta?.(FACTS_META) || null,
  };
}

/**
 * The checklist: [{ id, title, text, done, skipped, detail, href }]. Pure.
 * @param {ReturnType<typeof collectFacts>} f
 */
export function detectSteps(f) {
  const s = f.settings || {};
  const co = s.company || {};
  const ob = s.onboarding || {};
  const skipped = ob.skipped || {};
  const server = f.server || {};
  const named = Boolean(co.name && co.name.trim() && co.name !== DEFAULT_SETTINGS.company.name);
  const gst = isGstHstNumber(co.gstHstNo);
  const contact = Boolean(co.address || co.phone || co.email);
  const missing = [!named && 'company name', !contact && 'address or phone', !gst && 'GST/HST number'].filter(Boolean);
  const members = server.members ?? null;
  const steps = [
    { id: 'company', title: 'Company details and GST/HST number', text: 'Shown on every estimate and invoice. CRA requires your GST/HST number on invoices of $100 or more.',
      done: named && contact && gst, detail: missing.length ? `Still needed: ${missing.join(', ')}` : co.name, href: '#/settings' },
    { id: 'province', title: 'Province and code book', text: 'Picks the CEC amendments, the inspection authority and sales tax.',
      done: Boolean(ob.provinceAt) || (co.province && co.province !== DEFAULT_SETTINGS.company.province) || (s.codeBook && s.codeBook !== DEFAULT_SETTINGS.codeBook),
      detail: co.province ? `${PROVINCES.find((p) => p.code === co.province)?.name || co.province} · ${s.codeBook === 'NEC-2023' ? 'NEC 2023' : 'CEC 2024'}` : '', href: '#/settings' },
    { id: 'logo', title: 'Your logo', text: 'A small copy goes on printed estimates and invoices.', done: Boolean(co.logo), detail: co.logo ? 'Logo added' : '', href: '#/settings' },
    { id: 'rates', title: 'Labour rate and markup', text: 'Review your labour rate and material markup before quoting; check pricing in each quote.',
      done: Boolean(ob.ratesAt) || s.labourRateCents !== DEFAULT_RATE || s.markupPct !== DEFAULT_MARKUP,
      detail: `$${((s.labourRateCents ?? 0) / 100).toFixed(2)}/h · ${s.markupPct ?? 0}% markup`, href: '#/settings' },
    { id: 'pricebook', title: 'Import or add your price book', text: 'From QuickBooks, a supplier price list or any spreadsheet.',
      done: f.items > 0, detail: f.items ? `${f.items} item${f.items === 1 ? '' : 's'}` : '', href: '#/import?target=items' },
    { id: 'crew', title: 'Invite the crew', text: 'Each person signs in with their own account, or with a PIN on a shared iPad.',
      done: f.synced ? (members != null && members > 1) : f.employees > 1,
      detail: f.synced ? (members == null ? '' : `${members} member${members === 1 ? '' : 's'}${server.pins ? ` · ${server.pins} with a PIN` : ''}${server.devices ? ` · ${server.devices} shared iPad${server.devices === 1 ? '' : 's'}` : ''}`) : `${f.employees} employee${f.employees === 1 ? '' : 's'}`,
      href: f.synced ? '#/account' : '#/employees' },
    { id: 'connect', title: 'Connect payments, email and texts', text: 'Stripe for card payments, email from your own address, texts from your own number.',
      done: Boolean(server.payments || server.email || server.sms),
      detail: ['payments', 'email', 'sms'].filter((k) => server[k]).map((k) => ({ payments: 'Stripe', email: 'Email', sms: 'Texts' }[k])).join(', ') ? `Connected: ${['payments', 'email', 'sms'].filter((k) => server[k]).map((k) => ({ payments: 'Stripe', email: 'Email', sms: 'Texts' }[k])).join(', ')}` : '',
      href: '#/integrations' },
    { id: 'job', title: 'Create your first job', text: 'Jobs tie together the client, crew, drawings, time and invoices.', done: f.jobs > 0, detail: f.jobs ? `${f.jobs} job${f.jobs === 1 ? '' : 's'}` : '', href: '#/jobs?new=1' },
    { id: 'plans', title: 'Import a plan set', text: 'Drop in the PDF drawings; each sheet becomes a page you can mark up and take off from.', done: f.planSets > 0, detail: f.planSets ? `${f.planSets} sheet${f.planSets === 1 ? '' : 's'}` : '', href: '#/drawings' },
    { id: 'resisetup', title: 'Set up for residential service',
      text: 'Turn on online booking, the service-request inbox, close-and-collect and service plans — the tools a home-service shop runs on.',
      done: switchOn(s, 'booking'),
      detail: switchOn(s, 'booking') ? (server.bookingEnabled ? `Booking live at /${server.bookingSlug}` : 'Tools on — add your booking link below') : '' },
  ];
  for (const st of steps) { st.skipped = !st.done && Boolean(skipped[st.id]); }
  return steps.filter((st) => !STEP_MODULE[st.id] || moduleOn(s, STEP_MODULE[st.id]));
}

export function progress(steps) {
  const done = steps.filter((s) => s.done || s.skipped).length;
  return { done, total: steps.length, complete: done === steps.length, next: steps.find((s) => !s.done && !s.skipped) || null };
}

/** Presentation only: skipping a step never verifies the essentials or changes stored progress. */
export function onboardingJourney(steps) {
  const ids = ['company', 'province', 'rates'];
  const essential = ids.map((id) => steps.find((st) => st.id === id)).filter(Boolean);
  const later = steps.filter((st) => !ids.includes(st.id));
  return {
    essential, later,
    verified: essential.filter((st) => st.done).length,
    ready: essential.length === ids.length && essential.every((st) => st.done),
    next: essential.find((st) => !st.done && !st.skipped) || null,
    completed: steps.filter((st) => st.done).length,
    skipped: steps.filter((st) => st.skipped).length,
  };
}

/** The quote entry follows role, company switches and the server's effective plan features. */
export function onboardingQuoteAction({ canEstimate, enabled, synced = false, entitlements = null, estimateCount = 0 }) {
  if (!canEstimate) return { href: null, text: 'An owner or office teammate with Estimates access can prepare the quote.' };
  if (!enabled) return { href: null, text: 'Estimates are turned off for this company. You can keep setting up the tools you use.' };
  if (synced && !entitlements?.features?.includes('estimates')) return { href: null, text: 'Quote creation is available when your company plan includes Estimates.' };
  return estimateCount > 0
    ? { href: '#/estimates', label: 'Open estimates', text: 'Continue an existing estimate or create another for your next customer.' }
    : { href: '#/estimates/new', label: 'Create first quote', text: 'Add custom line items and labour. A price book can wait until you need it.' };
}

function quoteFor(ctx, facts) {
  return onboardingQuoteAction({
    canEstimate: Boolean(ctx.auth.can?.('estimates')), enabled: ctx.on ? ctx.on('estimates') : moduleOn(facts.settings, 'estimates'),
    synced: ctx.auth.synced, entitlements: ctx.app?.session?.me?.entitlements, estimateCount: facts.estimates,
  });
}

function checklistSummary(journey, total) {
  return `${journey.completed} of ${total} setup steps completed${journey.skipped ? `; ${journey.skipped} skipped` : ''}`;
}

/** Should the checklist show for this person? Owners and admins, until done or dismissed. */
export function showFor(auth, settings, steps) {
  return auth.isAdmin() && !settings?.onboarding?.dismissedAt && !progress(steps).complete;
}

// ---- things only the server knows (cached in meta for offline starts) --------------

export async function loadServerFacts(store, auth) {
  if (!auth.synced || !store.synced) return null;
  const out = { ...(store.meta(FACTS_META) || {}) };
  const { api } = await import('../session.js');
  try {
    const { data } = await api.get('/api/v1/members');
    out.members = data.filter((m) => m.status !== 'disabled').length;
    out.pins = data.filter((m) => m.hasPin).length;
  } catch { /* offline or not a manager */ }
  try { const { data } = await api.get('/api/v1/devices'); out.devices = data.filter((d) => !d.revokedAt).length; } catch { /* ignore */ }
  try { const { data } = await api.get('/api/v1/booking'); out.bookingSlug = data?.page?.slug || null; out.bookingEnabled = Boolean(data?.page?.enabled); } catch { /* ignore: not on the booking plan, or offline */ }
  try {
    const { available } = await import('./integrations.js');
    const a = await available(true);
    if (a) Object.assign(out, { payments: Boolean(a.payments), email: Boolean(a.email), sms: Boolean(a.sms) });
  } catch { /* ignore */ }
  out.at = new Date().toISOString();
  store.setMeta(FACTS_META, out);
  return out;
}

// ---- logo ---------------------------------------------------------------------------

/** Downscale an image file to at most `max` px and encode it small (PNG keeps transparency). */
export async function downscaleImage(file, { max = 320, maxChars = 120_000 } = {}) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That file is not an image this browser can read.')); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let out = c.toDataURL('image/png');
    for (const q of [0.9, 0.8, 0.7]) { if (out.length <= maxChars) break; out = c.toDataURL('image/jpeg', q); }
    if (out.length > maxChars) throw new Error('That image is too detailed to store as a logo. Try a simpler or smaller file.');
    return { dataUrl: out, width: c.width, height: c.height };
  } finally { URL.revokeObjectURL(url); }
}

/** The logo row: preview, Upload / Replace, Remove. Saves into settings.company.logo. */
export function logoField(ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const host = h('div', { class: 'ob-logo' });
  const draw = () => {
    const logo = store.settings().company?.logo;
    ui.clear(host).append(
      h('div', { class: 'ob-logo-box' }, logo ? h('img', { src: logo, alt: 'Company logo' }) : h('span', { class: 'muted' }, 'No logo')),
      h('div', { class: 'stack', style: { gap: 'var(--s2)' } },
        h('div', { class: 'row' },
          ui.button(logo ? 'Replace logo' : 'Upload logo', { size: 'sm', icon: 'upload', onClick: async () => {
            const file = await ui.pickFile('image/png,image/jpeg,image/webp,image/gif,image/svg+xml');
            if (!file) return;
            try {
              const { dataUrl } = await downscaleImage(file);
              store.saveSettings({ company: { ...store.settings().company, logo: dataUrl } });
              ui.toast('Logo saved', 'success');
              draw();
            } catch (e) { ui.toast(e.message, 'error', 4500); }
          } }),
          logo ? ui.button('Remove', { size: 'sm', variant: 'ghost danger', onClick: () => { const c = { ...store.settings().company }; delete c.logo; store.saveSettings({ company: c }); draw(); } }) : null),
        h('span', { class: 'hint muted' }, 'PNG or JPEG. Stored small (up to 320 px).')));
  };
  draw();
  return host;
}

// ---- dashboard card -------------------------------------------------------------------

/** The progress card for the dashboard, or null when it shouldn't show. */
export function onboardingCard(ctx) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const facts = collectFacts(store, { synced: auth.synced });
  const steps = detectSteps(facts);
  if (!showFor(auth, facts.settings, steps)) return null;
  const journey = onboardingJourney(steps);
  const quote = quoteFor(ctx, facts);
  const nextHref = '#/onboarding' + (journey.next ? '?step=' + journey.next.id : '');
  const card = ui.statusCard({
    tone: journey.ready ? 'success' : 'accent', icon: journey.ready ? 'check' : 'zap', eyebrow: 'Set up Fishtape', label: 'Set-up checklist',
    title: journey.ready ? 'Your quote basics are set' : 'Start with the essentials',
    meta: `${journey.verified} of ${journey.essential.length} essentials verified${journey.next ? ` - next: ${journey.next.title.toLowerCase()}` : ''}. ${checklistSummary(journey, steps.length)}.`,
    children: progressBar(h, journey),
    action: journey.ready && quote.href ? ui.button(quote.label, { variant: 'primary', icon: 'file-text', href: quote.href, size: 'lg' }) : ui.button('Continue', { variant: 'primary', icon: 'chevron-right', href: nextHref, size: 'lg' }),
    secondary: h('span', { class: 'ob-card-more' },
      journey.ready ? ui.button('More setup', { variant: 'ghost', href: '#/onboarding' }) : null,
      ui.button('Hide', { variant: 'ghost', icon: 'eye-off', title: 'Hide the checklist', onClick: () => dismiss(ctx) })),
  });
  card.classList.add('ob-card');
  return card;
}

function progressBar(h, journey) {
  const pct = journey.essential.length ? Math.round((journey.verified / journey.essential.length) * 100) : 0;
  return h('div', { class: 'progress ob-progress', role: 'progressbar', 'aria-label': 'Verified essentials', 'aria-valuemin': '0', 'aria-valuemax': String(journey.essential.length), 'aria-valuenow': String(journey.verified) },
    h('i', { style: { width: `${pct}%` } }));
}

async function dismiss(ctx) {
  const { store, ui } = ctx;
  if (!(await ui.confirmDialog('Hide the set-up checklist for everyone in the company? You can bring it back from Settings.', { title: 'Hide checklist', okLabel: 'Hide', danger: false }))) return;
  store.saveSettings({ onboarding: { ...(store.settings().onboarding || {}), dismissedAt: new Date().toISOString() } });
  ui.toast('Checklist hidden. Settings → Set-up checklist brings it back.');
}

// ---- one screen per step ----------------------------------------------------------------

function saveOb(store, patch) { store.saveSettings({ onboarding: { ...(store.settings().onboarding || {}), ...patch } }); }

/** How each step looks on its own screen: a short title and a tile, like a new iPhone's setup. */
const STEP_LOOK = {
  company: { short: 'Your company', icon: 'briefcase', tone: 'amber' },
  province: { short: 'Where you work', icon: 'map-pin', tone: 'red' },
  rates: { short: 'Your rates', icon: 'dollar', tone: 'green' },
  logo: { short: 'Your logo', icon: 'image', tone: 'purple' },
  pricebook: { short: 'Your price book', icon: 'box', tone: 'teal' },
  crew: { short: 'Your crew', icon: 'users', tone: 'blue' },
  connect: { short: 'Payments, email and texts', icon: 'link', tone: 'purple' },
  job: { short: 'Your first job', icon: 'briefcase', tone: 'orange' },
  plans: { short: 'A plan set', icon: 'layers', tone: 'orange' },
  resisetup: { short: 'Residential service', icon: 'home', tone: 'green' },
};

/**
 * What a step's screen holds: { body, primary } where primary is the action-bar button
 * ({ label, icon, onClick } or { submit: fn } for a form, labelled Continue).
 * `next()` moves on to the next step; `redraw()` draws this screen again.
 */
function stepContent(ctx, st, { next, redraw }) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const s = store.settings();
  const co = s.company || {};
  const { formGroup, actionRow } = helpers(ui);
  const form = (fields, onSave, header) => {
    const f = h('form', { onSubmit: (e) => { e.preventDefault(); go(); } }, ui.formGrid(fields), h('button', { type: 'submit', hidden: true }));
    const go = () => { if (!f.reportValidity()) return; onSave(ui.readForm(f)); next(); };
    return { body: formGroup(header, f), primary: { label: 'Continue', icon: 'chevron-right', onClick: go } };
  };
  const moveOn = { label: st.done ? 'Next' : 'Not now', icon: 'chevron-right', variant: 'secondary', onClick: () => next() };
  switch (st.id) {
    case 'company': return form([
      { label: 'Company name', name: 'name', value: co.name === DEFAULT_SETTINGS.company.name ? '' : co.name, required: true, span: true },
      { label: 'Phone', name: 'phone', type: 'tel', value: co.phone },
      { label: 'Email', name: 'email', type: 'email', value: co.email },
      { label: 'Address', name: 'address', value: co.address, span: true },
      { label: 'GST/HST registration no.', name: 'gstHstNo', value: co.gstHstNo, placeholder: '123456789 RT0001', hint: '9-digit business number, RT, 4 digits' },
      { label: 'Contractor licence no.', name: 'licenceNo', value: co.licenceNo },
    ], (v) => {
      if (v.gstHstNo && !isGstHstNumber(v.gstHstNo)) ui.toast('That GST/HST number does not look like 123456789 RT0001. Saved anyway.', 'info', 4000);
      store.saveSettings({ company: { ...store.settings().company, ...v } });
      ui.toast('Company details saved', 'success');
    }, 'Shown on every estimate and invoice');
    case 'province': return form([
      { label: 'Province / territory', name: 'province', type: 'select', value: co.province || 'ON', options: PROVINCES.map((p) => ({ value: p.code, label: p.name })) },
      { label: 'Code book', name: 'codeBook', type: 'select', value: s.codeBook || 'CEC-2024', options: CODE_BOOKS.map((b) => ({ value: b.id, label: b.label })) },
    ], (v) => {
      store.saveSettings({ company: { ...store.settings().company, province: v.province }, codeBook: v.codeBook });
      saveOb(store, { provinceAt: new Date().toISOString() });
      ui.toast('Saved. Check the sales tax set-up in Settings.', 'success', 3500);
    }, 'Confirm where you work');
    case 'logo': return {
      body: formGroup('Printed on estimates and invoices', logoField({ ...ctx, ui: { ...ui, toast: (m, k, ms) => { ui.toast(m, k, ms); redraw(); } } })),
      primary: moveOn,
    };
    case 'rates': return form([
      { label: 'Labour rate (per hour)', name: 'labourRateCents', type: 'money', value: s.labourRateCents, required: true },
      { label: 'Material markup %', name: 'markupPct', type: 'number', step: '0.1', min: 0, value: s.markupPct },
    ], (v) => {
      store.saveSettings({ labourRateCents: v.labourRateCents, markupPct: v.markupPct ?? 0 });
      saveOb(store, { ratesAt: new Date().toISOString() });
      ui.toast('Rates saved', 'success');
    }, 'Review before your first quote');
    case 'pricebook': return { primary: moveOn, body: ui.listGroup({ header: 'Bring it in' },
      actionRow({ icon: 'upload', tone: 'teal', title: 'Import a price list', subtitle: 'QuickBooks, a supplier list or any spreadsheet', href: '#/import?target=items' }),
      actionRow({ icon: 'plus', tone: 'gray', title: 'Add items by hand', href: '#/inventory' })) };
    case 'crew': return { primary: moveOn, body: auth.synced
      ? ui.listGroup({ header: 'Bring your people in', footer: 'Invite by email, or add crew who only sign in with a PIN on a shared iPad.' },
        actionRow({ icon: 'plus', tone: 'blue', title: 'Invite someone', onClick: () => inviteSheet(ctx, redraw) }),
        actionRow({ icon: 'key', tone: 'gray', title: 'Shared iPad and PINs', href: '#/account' }),
        actionRow({ icon: 'upload', tone: 'teal', title: 'Import employees', href: '#/import?target=employees' }))
      : ui.listGroup({ header: 'Bring your people in', footer: 'Sign in to your company to invite people.' },
        actionRow({ icon: 'plus', tone: 'blue', title: 'Add employees', href: '#/employees' }),
        actionRow({ icon: 'upload', tone: 'teal', title: 'Import employees', href: '#/import?target=employees' })) };
    case 'connect': return { primary: moveOn, body: ui.listGroup({ footer: auth.synced ? 'Each account is yours: payments go to your Stripe, emails come from your address.' : 'Needs a signed-in company.' },
      actionRow({ icon: 'link', tone: 'purple', title: 'Open Integrations', href: '#/integrations' })) };
    case 'job': return { primary: moveOn, body: ui.listGroup({ header: 'Start one' },
      actionRow({ icon: 'plus', tone: 'orange', title: 'New job', href: '#/jobs?new=1' }),
      actionRow({ icon: 'upload', tone: 'teal', title: 'Import jobs', href: '#/import?target=jobs' })) };
    case 'plans': return { primary: moveOn, body: ui.listGroup({ footer: 'Use Import PDF; a multi-page set becomes one sheet per page.' },
      actionRow({ icon: 'layers', tone: 'orange', title: 'Open Drawings', href: '#/drawings' })) };
    case 'resisetup': {
      const laneOn = switchOn(store.settings(), 'booking');
      if (!laneOn) {
        return {
          body: ui.listGroup({ footer: 'Turns on online booking + the service-request inbox, the Get paid close-out flow, and residential service plans. Each stays yours to switch off again in Settings → Modules.' },
            ui.listRow({ icon: 'calendar', tone: 'blue', title: 'Online booking and requests' }), ui.listRow({ icon: 'dollar', tone: 'green', title: 'Get paid close-out' }), ui.listRow({ icon: 'star', tone: 'amber', title: 'Service plans' })),
          primary: { label: 'Turn on the tools', icon: 'check', onClick: () => {
            const m = { ...(store.settings().modules || {}) };
            for (const id of RESI_SWITCHES) m[id] = true;
            store.saveSettings({ modules: m });
            ui.toast('Residential service tools turned on', 'success');
            redraw();
          } },
        };
      }
      const server = store.meta?.(FACTS_META) || {};
      const reviewUrl = s.notifications?.review?.url || '';
      const plans = store.count('serviceMemberships');
      const origin = (typeof location !== 'undefined' && location.origin) || '';
      const link = server.bookingSlug ? hostedLink(origin, server.bookingSlug) : '';
      const tick = (ok) => h('span', { class: ['ob-tick', ok ? 'ok' : null], 'aria-hidden': 'true' }, ok ? ui.icon('check', 16) : '');
      return { primary: moveOn, body: [
        ui.listGroup({ header: 'Your service tools', footer: 'Get paid (close-out) and the on-the-way / review-ask emails are ready once the link is live.' },
          ui.listRow({ leading: tick(Boolean(server.bookingEnabled)), title: 'Booking page', subtitle: server.bookingEnabled ? 'Live' : 'Claim your link', href: '#/servicerequests' }),
          ui.listRow({ leading: tick(Boolean(reviewUrl)), title: 'Review request link', subtitle: reviewUrl ? 'Set' : 'Add your Google review link', href: '#/settings/messages' }),
          ui.listRow({ leading: tick(plans > 0), title: 'Service plans', subtitle: plans ? `${plans} plan${plans === 1 ? '' : 's'}` : 'Create a membership', href: '#/memberships' })),
        link ? ui.listGroup({ header: 'Your booking link' }, ui.listRow({ title: h('span', { class: 'mono' }, link), multiline: true,
          accessory: ui.button('Copy', { size: 'sm', icon: 'copy', onClick: () => { try { navigator.clipboard?.writeText(link); ui.toast('Booking link copied', 'success'); } catch { /* clipboard blocked */ } } }) })) : null,
      ] };
    }
    default: return { body: null, primary: moveOn };
  }
}

function helpers(ui) {
  return {
    formGroup: (header, ...kids) => ui.listGroup({ header, className: 'adm-form-group' }, ui.h('div', { class: 'adm-form' }, ...kids)),
    actionRow: (o) => ui.listRow({ ...o, multiline: true }),
  };
}

const INVITE_ROLES = [['electrician', 'Electrician'], ['apprentice', 'Apprentice'], ['foreman', 'Foreman'], ['office', 'Office'], ['admin', 'Admin']];

/** Add a member: with an email they get an invite to set a password; without, they are PIN-only crew. */
function inviteSheet(ctx, done) {
  const { ui, store } = ctx;
  ui.formSheet({
    title: 'Invite someone', submitLabel: 'Invite',
    fields: [
      { label: 'Name', name: 'name', required: true, span: true },
      { label: 'Email', name: 'email', type: 'email', hint: 'Leave blank for crew who only sign in with a PIN on a shared iPad', span: true },
      { label: 'Role', name: 'role', type: 'select', value: 'electrician', options: INVITE_ROLES.map(([value, label]) => ({ value, label })) },
      { label: 'Also add to Employees', name: 'employee', type: 'checkbox', value: true },
    ],
    onSubmit: (v) => {
      (async () => {
        const { api } = await import('../session.js');
        let employeeId;
        if (v.employee) employeeId = store.add('employees', { name: v.name.trim(), role: v.role, email: v.email || '', phone: '', licenceNo: '', licenceExpiry: '', rateCents: 0, active: true, color: '#1f5fb8' }).id;
        try {
          await api.post('/api/v1/members', { name: v.name.trim(), role: v.role, ...(v.email ? { email: v.email.trim() } : {}), ...(employeeId ? { employeeId } : {}) });
          ui.toast(v.email ? `Invite sent to ${v.email}` : `${v.name} added. Set their PIN under Account → Shared iPad.`, 'success', 4500);
          await loadServerFacts(store, ctx.auth);
          done();
        } catch (e) { ui.toast(e.message, 'error', 5000); }
      })();
    },
  });
}

// ---- the page ---------------------------------------------------------------------------
//   #/onboarding            the overview: progress, the first quote, the essentials, later setup
//   #/onboarding?step=<id>  one step on its own screen; Continue saves and moves to the next one

export default {
  id: 'onboarding',
  title: 'Set-up checklist',
  icon: 'check',
  group: 'admin',
  perm: 'settings',
  hidden: true,
  render(root, ctx) {
    const { store, ui, auth } = ctx;
    const { h } = ui;
    let open = ctx.query.step || null;
    let laterOpen = false;
    const host = h('div', { class: 'ob-flow' });
    root.append(host);

    /** Show a step (or the overview, null): through the router in the app, in place otherwise. */
    const go = (id) => {
      if (ctx.nav) { ctx.nav(id ? `onboarding?step=${encodeURIComponent(id)}` : 'onboarding'); return; }
      open = id; draw();
    };
    /** The step after `id` that still needs doing: the rest of its section first, then the other. */
    const after = (steps, id) => {
      const journey = onboardingJourney(steps);
      const order = [...journey.essential, ...journey.later];
      const i = order.findIndex((st) => st.id === id);
      const isEssential = journey.essential.some((st) => st.id === id);
      if (isEssential) return journey.next?.id || null; // essentials first; then the overview shows the quote
      return order.slice(i + 1).find((st) => !st.done && !st.skipped)?.id || null;
    };

    const stepRow = (st, i) => {
      const row = ui.listRow({
        leading: h('span', { class: ['ob-tick', st.done ? 'ok' : st.skipped ? 'skip' : null], 'aria-hidden': 'true' }, st.done ? ui.icon('check', 16) : st.skipped ? ui.icon('minus', 16) : String(i + 1)),
        title: st.title, subtitle: st.detail || null, multiline: true,
        badge: st.done ? ui.badge('Done', 'success') : st.skipped ? ui.badge('Skipped') : null,
        onClick: () => go(st.id),
      });
      row.classList.add('ob-step');
      if (st.done) row.classList.add('done'); else if (st.skipped) row.classList.add('skipped');
      row.dataset.step = st.id;
      row.querySelector('.ios-row').classList.add('ob-step-head');
      return row;
    };

    function overview(steps, journey, facts) {
      const quote = quoteFor(ctx, facts);
      const quoteLabel = !journey.ready && quote.href === '#/estimates/new' ? 'Start a draft quote' : quote.label;
      const laterRemaining = journey.later.filter((st) => !st.done && !st.skipped).length;
      const nextLater = journey.later.find((st) => !st.done && !st.skipped);
      const dismissed = Boolean(store.settings().onboarding?.dismissedAt);
      const start = ui.statusCard({
        tone: journey.ready ? 'success' : 'accent', icon: journey.ready ? 'check' : 'zap', eyebrow: 'Setup progress', label: 'Setup progress',
        title: journey.ready ? 'Your quote basics are set' : 'Start with three essentials',
        meta: `${journey.verified} of ${journey.essential.length} essentials verified. ${checklistSummary(journey, steps.length)}.`,
        children: [progressBar(h, journey),
          journey.essential.some((st) => st.skipped) ? h('p', { class: 'ob-caption' }, 'Skipped essentials still need review; they are not verified.') : null],
      });
      start.classList.add('ob-start');
      const quoteGroup = ui.listGroup({ header: facts.estimates > 0 ? 'Keep your quoting moving' : 'Build a useful first quote', className: 'ob-quote-entry',
        footer: [quote.text, quote.href && !journey.ready ? 'You can start a draft while finishing setup. Review the essentials, tax and prices before sending.' : null].filter(Boolean).join(' ') },
      quote.href ? ui.listRow({ icon: 'file-text', tone: 'green', title: quoteLabel, href: quote.href }) : ui.listRow({ icon: 'file-text', tone: 'gray', title: 'Quotes', subtitle: 'Not available yet' }));
      const essentials = ui.listGroup({ header: 'Essentials', footer: 'Company details, where you work and the rates to review before quoting.' }, journey.essential.map(stepRow));
      essentials.querySelector('.ios-group-header h2').id = 'ob-essentials-title';
      essentials.setAttribute('aria-labelledby', 'ob-essentials-title');
      const later = h('details', { class: 'ob-later', open: laterOpen, onToggle: (e) => { if (e.currentTarget.isConnected) laterOpen = e.currentTarget.open; } },
        h('summary', null, `More setup for later${laterRemaining ? ` - ${laterRemaining} remaining` : ''}`),
        h('div', { class: 'ob-later-body' },
          h('p', { class: 'ob-caption muted' }, 'Add your logo, price book, team and connected tools when you need them. Completed and skipped steps stay available here.'),
          ui.listGroup({ label: 'More setup' }, journey.later.map((st, i) => stepRow(st, i + journey.essential.length)))));
      const visibility = ui.listGroup({ footer: dismissed ? 'Hidden from the dashboard for everyone in the company.' : 'Shows on the dashboard for owners and admins until setup is done.' },
        dismissed
          ? ui.listRow({ icon: 'eye', tone: 'gray', title: 'Show on the dashboard', onClick: () => { saveOb(store, { dismissedAt: null }); draw(); }, chevron: false })
          : ui.listRow({ icon: 'eye-off', tone: 'gray', title: 'Hide checklist', onClick: () => dismiss(ctx), chevron: false }));
      const primary = journey.next ? { label: 'Continue setup', icon: 'chevron-right', onClick: () => go(journey.next.id), dataset: { obNext: journey.next.id } }
        : journey.ready && quote.href ? { label: quoteLabel, icon: 'file-text', href: quote.href }
          : nextLater ? { label: 'Continue setup', icon: 'chevron-right', onClick: () => go(nextLater.id), dataset: { obNext: nextLater.id } } : null;
      return ui.page({ title: 'Set-up checklist', subtitle: 'Start with the essentials, then build your first quote', className: 'is-reading ob-page' },
        start, quoteGroup, essentials, later, visibility, primary ? ui.actionBar(primary) : null);
    }

    function stepScreen(st, steps, journey) {
      const essential = journey.essential.some((x) => x.id === st.id);
      const section = essential ? journey.essential : journey.later;
      const idx = section.findIndex((x) => x.id === st.id);
      const look = STEP_LOOK[st.id] || { short: st.title, icon: 'check', tone: 'gray' };
      const next = () => go(after(detectSteps(collectFacts(store, { synced: auth.synced })), st.id));
      const content = stepContent(ctx, st, { next, redraw: () => draw() });
      const skip = st.done ? null : ui.listGroup({ className: 'ob-skip', footer: st.skipped ? 'Skipped for now. It stays here to finish later.' : 'You can come back to this any time.' },
        ui.listRow({ title: st.skipped ? 'Undo skip' : 'Skip this step', chevron: false, onClick: () => {
          const sk = { ...(store.settings().onboarding?.skipped || {}) };
          const wasSkipped = st.skipped;
          if (wasSkipped) delete sk[st.id]; else sk[st.id] = true;
          saveOb(store, { skipped: sk });
          if (wasSkipped) draw(); else next();
        } }));
      const p = content.primary;
      const bar = p ? ui.actionBar({ ...p, dataset: { obPrimary: st.id } }) : null;
      return ui.page({
        title: look.short, subtitle: `${essential ? 'Essentials' : 'More setup'} · ${idx + 1} of ${section.length}`,
        back: { href: '#/onboarding', label: 'Set-up' }, className: 'is-reading ob-page ob-step-page',
      },
      h('section', { class: ['ob-step', 'open', st.done ? 'done' : st.skipped ? 'skipped' : null], dataset: { step: st.id }, 'aria-label': st.title },
        h('div', { class: 'ob-dots', 'aria-hidden': 'true' }, section.map((x, i) => h('span', { class: [i === idx ? 'on' : null, x.done ? 'done' : null] }))),
        h('header', { class: 'ob-hero' },
          h('span', { class: ['ios-tile', 'lg', `tone-${look.tone}`], 'aria-hidden': 'true' }, ui.icon(look.icon, 28)),
          h('h2', { class: 'ob-hero-title' }, st.title),
          h('p', { class: 'ob-hero-text' }, st.text),
          st.done ? ui.badge(st.detail ? `Done · ${st.detail}` : 'Done', 'success') : st.skipped ? ui.badge('Skipped') : null),
        content.body,
        skip,
        bar));
    }

    const draw = () => {
      const facts = collectFacts(store, { synced: auth.synced });
      const steps = detectSteps(facts);
      const journey = onboardingJourney(steps);
      const st = open ? steps.find((x) => x.id === open) : null;
      ui.clear(host).append(st ? stepScreen(st, steps, journey) : overview(steps, journey, facts));
      // Back from a step lands on the overview in place when there is no router (tests, embeds).
      if (!ctx.nav) host.querySelector('.navbar-back')?.addEventListener('click', (e) => { e.preventDefault(); open = null; draw(); });
    };
    draw();
    loadServerFacts(store, auth).then(() => { if (root.isConnected && host.isConnected) draw(); });
    let t = null;
    const off = store.on('*', (e) => {
      if (e.coll === 'auditLog') return;
      clearTimeout(t);
      t = setTimeout(() => {
        const typing = host.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
        if (!document.querySelector('.sheet, .dialog') && !typing && host.isConnected) draw();
      }, 300);
    });
    return () => { off(); clearTimeout(t); };
  },
};
