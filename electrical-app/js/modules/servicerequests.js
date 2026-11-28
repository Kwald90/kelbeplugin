// Service requests (#/servicerequests): the resi service-shop front door, office side. Two views:
//   - Inbox: incoming kind:'service' leads (lib/service-requests.js serviceInbox), most urgent first,
//     grouped by urgency; tap one for the request in a sheet, then Schedule it into a job (reuses the
//     Leads won->create-job path) or decline it. Swipe a request to schedule, call or decline.
//   - Booking setup: claim the public booking slug, choose which service types and intake fields the
//     form offers, edit the confirmation message, and copy the hosted link + iframe embed snippet.
// The form's content is ordinary settings (settings.booking, synced like everything else); only the
// slug lives server-side (routes/v1/booking.js) because it is globally unique.
// Apple-style flow: docs/ux/flow-guide.md.
import { serviceInbox, summarizeRequest, urgencyLabel, serviceTypeLabel, SERVICE_TYPES, URGENCY } from '../lib/service-requests.js';
import { OPTIONAL_FIELDS, normalizeBooking, embedSnippet, hostedLink, slugProblem, suggestSlug } from '../lib/booking.js';
import { setStage, openLeadSheet } from './leads.js';
import { switchRow, controlRow } from './clients.js';
import { api, session } from '../session.js';

const URGENCY_TONE = { emergency: 'danger', urgent: 'warning', soon: 'info', flexible: 'neutral' };
const URGENCY_TILE = { emergency: 'red', urgent: 'orange', soon: 'blue', flexible: 'gray' };
const EXTERNAL = '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5"/>';
const shortUrgency = (u) => urgencyLabel(u).split(' — ')[0] || 'Flexible';
const telOf = (p) => String(p || '').replace(/[^0-9+]/g, '');

async function copyText(ui, text, label) {
  try {
    await navigator.clipboard.writeText(text);
    ui.toast(`${label} copied`, 'success');
  } catch {
    ui.toast('Copy failed — select the text and copy it', 'error');
  }
}

// ---------- inbox ----------

const schedule = (ctx, r) => setStage(ctx, ctx.store.get('leads', r.id), 'won');
async function decline(ctx, r) {
  if (await ctx.ui.confirmDialog(`Decline the request from ${r.contactName || 'this customer'}?`, { okLabel: 'Decline', danger: true })) {
    setStage(ctx, ctx.store.get('leads', r.id), 'lost');
  }
}

/** One request in full: who, what, where and when, with Schedule as the one primary action. */
function requestSheet(ctx, r) {
  const { ui } = ctx;
  const { h } = ui;
  const phone = telOf(r.phone);
  const s = ui.openSheet({
    title: r.contactName || r.title || 'Service request', subtitle: summarizeRequest(r),
    body: h('div', { class: 'crm-sheet' },
      ui.listGroup({},
        phone ? ui.listRow({ icon: 'phone', tone: 'green', title: r.phone, subtitle: 'Call', href: 'tel:' + phone, chevron: false }) : null,
        r.email ? ui.listRow({ icon: 'mail', tone: 'blue', title: r.email, subtitle: 'Email', href: 'mailto:' + r.email, chevron: false }) : null,
        r.serviceAddress ? ui.listRow({ icon: 'map-pin', tone: 'red', title: r.serviceAddress, subtitle: 'Directions in Maps', href: 'https://maps.apple.com/?q=' + encodeURIComponent(r.serviceAddress), target: '_blank', rel: 'noopener', multiline: true }) : null),
      ui.listGroup({ className: 'crm-facts' },
        ui.listRow({ title: 'Service', value: serviceTypeLabel(r.serviceType) }),
        ui.listRow({ title: 'How soon', value: shortUrgency(r.urgency) }),
        r.preferredTimes ? ui.listRow({ title: 'Preferred times', value: r.preferredTimes }) : null,
        ui.listRow({ title: 'Received', value: r.createdAt ? ui.fmtDateTime(r.createdAt) : '—' })),
      r.notes ? ui.listGroup({ header: 'What they said' }, h('div', { class: 'crm-message-body' }, r.notes)) : null,
      ui.listGroup({},
        ui.listRow({ icon: 'edit', tone: 'gray', title: 'Edit as a lead', subtitle: 'Stage, value, notes and follow-ups', onClick: () => { s.close(); openLeadSheet(ctx, ctx.store.get('leads', r.id)); } })),
      ui.listGroup({ className: 'crm-danger' }, ui.listRow({ title: 'Decline request', danger: true, onClick: () => { s.close(); decline(ctx, r); } }))),
    actions: [h('span', { class: 'grow' }), ui.button('Close', { variant: 'ghost', onClick: () => s.close() }),
      ui.button('Schedule', { variant: 'primary', icon: 'briefcase', onClick: () => { s.close(); schedule(ctx, r); } })],
  });
}

function inboxView(ctx, body) {
  const { store, ui } = ctx;
  const { h } = ui;
  const requests = serviceInbox(store.list('leads'));
  ui.clear(body);
  if (!requests.length) {
    body.append(ui.empty({
      icon: 'mail', title: 'No service requests yet',
      text: 'Requests from your public booking page land here. Turn on your booking page in Booking setup and share the link.',
    }));
    return;
  }
  const row = (r) => {
    const phone = telOf(r.phone);
    return ui.listRow({
      icon: 'wrench', tone: URGENCY_TILE[r.urgency] || 'gray',
      title: r.contactName || r.title || 'Service request',
      subtitle: [serviceTypeLabel(r.serviceType), r.serviceAddress, r.phone].filter(Boolean).join(' · '),
      badge: r.urgency && r.urgency !== 'flexible' ? ui.badge(shortUrgency(r.urgency), URGENCY_TONE[r.urgency] || 'neutral') : null,
      value: r.createdAt ? ui.fmtDate(r.createdAt, { month: 'short', day: 'numeric' }) : null,
      onClick: () => requestSheet(ctx, store.get('leads', r.id) || r), dataset: { request: r.id },
      swipe: [
        { label: 'Schedule', icon: 'briefcase', tone: 'accent', onClick: () => schedule(ctx, r) },
        phone ? { label: 'Call', icon: 'phone', tone: 'success', onClick: () => { location.href = 'tel:' + phone; } } : null,
        { label: 'Decline', icon: 'x', tone: 'danger', onClick: () => decline(ctx, r) },
      ],
    });
  };
  for (const u of [...URGENCY.map((x) => x.id), null]) {
    const rows = requests.filter((r) => (u ? r.urgency === u : !URGENCY.some((x) => x.id === r.urgency)));
    if (rows.length) body.append(ui.listGroup({ header: `${u ? shortUrgency(u) : 'Other'} · ${rows.length}` }, rows.map(row)));
  }
  body.append(h('p', { class: 'ios-group-footer crm-hint' }, 'Tap a request to read it and schedule it. Swipe left to schedule, call or decline.'));
}

// ---------- booking setup ----------

function setupView(ctx, body) {
  const { store, ui } = ctx;
  const { h } = ui;
  ui.clear(body);

  const s = store.settings();
  const booking = normalizeBooking(s.booking);
  // Server-held slug state (loaded below). Null until known.
  const state = { slug: '', enabled: false, loaded: false };

  const save = (patch) => {
    const next = normalizeBooking({ ...booking, ...patch });
    Object.assign(booking, next);
    store.saveSettings({ booking: next });
  };

  // --- the public link + embed snippet (shown once a slug is live) ---
  const linkCard = h('div');
  const renderLink = () => {
    ui.clear(linkCard);
    if (!state.loaded) { linkCard.append(ui.listGroup({ header: 'Your booking page' }, ui.listRow({ title: 'Loading your booking link…' }))); return; }
    if (!state.slug) {
      linkCard.append(ui.listGroup({ header: 'Your booking page' }, ui.listRow({ icon: 'link', tone: 'gray', title: 'No booking link yet', subtitle: 'Claim a web address above to get your link and embed snippet.', multiline: true })));
      return;
    }
    const url = hostedLink(location.origin, state.slug);
    const snippet = embedSnippet(location.origin, state.slug);
    linkCard.append(
      ui.listGroup({ header: 'Your booking page', footer: state.enabled ? 'Accepting requests.' : 'Turn on "Accept requests" above to take bookings.' },
        ui.listRow({ icon: 'link', tone: state.enabled ? 'green' : 'gray', title: url, subtitle: 'Hosted link: share it directly', multiline: true, badge: ui.badge(state.enabled ? 'Live' : 'Off', state.enabled ? 'success' : 'neutral') }),
        ui.listRow({ icon: 'copy', tone: 'blue', title: 'Copy link', onClick: () => copyText(ui, url, 'Link') }),
        ui.listRow({ icon: EXTERNAL, tone: 'gray', title: 'Open booking page', onClick: () => window.open(url, '_blank', 'noopener') })),
      ui.listGroup({ header: 'Embed on your website', footer: 'Paste this HTML into your website where the form should appear.' },
        controlRow(ui, h('textarea', { class: 'input crm-code crm-grow', readonly: true, rows: 3, 'aria-label': 'Embed code' }, snippet)),
        ui.listRow({ icon: 'copy', tone: 'blue', title: 'Copy embed code', onClick: () => copyText(ui, snippet, 'Embed code') })));
  };

  // --- slug claim + on/off (server-backed) ---
  const claimCard = h('div');
  const renderClaim = () => {
    ui.clear(claimCard);
    if (session.isDemo() || !session.online) {
      claimCard.append(ui.listGroup({ header: 'Booking web address' },
        ui.listRow({ icon: 'lock', tone: 'gray', title: 'Sign in and go online to claim your address', subtitle: 'Your public booking address is held on the server.', multiline: true })));
      return;
    }
    const slugInput = h('input', { class: 'input', value: state.slug || suggestSlug(s.company?.name), placeholder: 'your-shop', maxlength: 63, 'aria-label': 'Booking web address' });
    const status = h('div', { class: 'crm-status-line', role: 'status' });
    const enableToggle = h('input', { type: 'checkbox', checked: state.enabled, 'aria-label': 'Accept requests' });
    const claim = async () => {
      const slug = String(slugInput.value || '').trim().toLowerCase();
      const problem = slugProblem(slug);
      if (problem) { status.textContent = problem; return; }
      status.textContent = 'Saving…';
      try {
        const out = await api.put('/api/v1/booking', { slug, enabled: enableToggle.checked });
        state.slug = out.page?.slug || slug; state.enabled = Boolean(out.page?.enabled);
        status.textContent = '';
        ui.toast('Booking page saved', 'success');
        renderClaim(); renderLink();
      } catch (e) {
        status.textContent = e.code === 'slug_taken' ? 'That address is already in use. Try another.'
          : e.code === 'feature_not_in_plan' ? 'Online booking is on the Fully Loaded plan and up.'
            : e.message || 'Could not save. Try again.';
      }
    };
    claimCard.append(ui.listGroup({ header: 'Booking web address', footer: 'Lower-case letters, numbers and dashes. This is the public link customers use.' },
      controlRow(ui, h('label', { class: 'crm-slug' }, h('span', { class: 'crm-slug-prefix' }, '…/book/'), slugInput), ui.button('Save', { variant: 'primary', onClick: claim })),
      status,
      switchRow(ui, { title: 'Accept requests', subtitle: 'Turn the page on', input: enableToggle })));
    enableToggle.addEventListener('change', () => { if (state.slug) claim(); });
  };

  // --- what the form offers (settings); each field saves when it changes ---
  const input = (props, onSave) => {
    const { rows, value, ...rest } = props;
    const el = rows ? h('textarea', { class: 'input', rows, ...rest }, value || '') : h('input', { class: 'input', value: value || '', ...rest });
    el.addEventListener('change', () => onSave(el.value));
    return el;
  };
  const labelled = (label, control) => controlRow(ui, h('label', { class: 'field crm-grow' }, h('span', null, label), control));

  const typeRows = SERVICE_TYPES.map((t) => {
    const cb = h('input', { type: 'checkbox', checked: booking.serviceTypes.includes(t.id), 'aria-label': t.label });
    cb.addEventListener('change', () => {
      const set = new Set(booking.serviceTypes);
      if (cb.checked) set.add(t.id); else set.delete(t.id);
      save({ serviceTypes: SERVICE_TYPES.map((x) => x.id).filter((id) => set.has(id)) });
    });
    return switchRow(ui, { title: t.label, input: cb });
  });
  const fieldRows = OPTIONAL_FIELDS.map((f) => {
    const cb = h('input', { type: 'checkbox', checked: booking.fields[f.id] !== false, 'aria-label': f.label });
    cb.addEventListener('change', () => save({ fields: { ...booking.fields, [f.id]: cb.checked } }));
    return switchRow(ui, { title: f.label, input: cb });
  });

  const formCard = h('div', null,
    ui.listGroup({ header: 'Your booking form', footer: 'Changes save as you go.' },
      labelled('Business name on the form', input({ value: booking.businessName, placeholder: s.company?.name || 'Your shop', maxlength: 120 }, (v) => save({ businessName: v }))),
      labelled('Intro (optional)', input({ value: booking.intro, rows: 2, maxlength: 600 }, (v) => save({ intro: v }))),
      labelled('Confirmation message', input({ value: booking.confirmation, rows: 2, maxlength: 600 }, (v) => save({ confirmation: v })))),
    ui.listGroup({ header: 'Service types you offer' }, typeRows),
    ui.listGroup({ header: 'Intake fields to ask for' }, fieldRows),
    ui.listGroup({ header: 'Contact shown on the form' },
      labelled('Contact phone (optional)', input({ type: 'tel', value: booking.contactPhone, placeholder: s.company?.phone || '', maxlength: 40 }, (v) => save({ contactPhone: v }))),
      labelled('Contact email (optional)', input({ type: 'email', value: booking.contactEmail, placeholder: s.company?.email || '', maxlength: 254 }, (v) => save({ contactEmail: v })))));

  body.append(claimCard, linkCard, formCard);
  renderClaim();
  renderLink();

  // Load the server-held slug state (owner/admin only).
  if (!session.isDemo() && session.online) {
    api.get('/api/v1/booking').then((out) => {
      state.slug = out.page?.slug || ''; state.enabled = Boolean(out.page?.enabled); state.loaded = true;
      renderClaim(); renderLink();
    }).catch(() => { state.loaded = true; renderLink(); });
  } else {
    state.loaded = true; renderLink();
  }
}

export default {
  id: 'servicerequests',
  title: 'Service requests',
  icon: 'mail',
  group: 'sales',
  perm: 'leads',
  render(root, ctx) {
    const { ui, store } = ctx;
    const { h } = ui;
    let view = ctx.query.view === 'setup' ? 'setup' : 'inbox';
    const body = h('div', { class: 'crm-list' });
    const count = () => serviceInbox(store.list('leads')).length;
    const seg = ui.segmented([{ id: 'inbox', label: 'Inbox', count: count() }, { id: 'setup', label: 'Booking setup' }], view,
      (v) => { view = v; history.replaceState(null, '', `#/servicerequests${v === 'setup' ? '?view=setup' : ''}`); draw(); }, { label: 'Service requests view', className: 'crm-seg' });
    const draw = () => {
      if (view === 'setup') setupView(ctx, body);
      else inboxView(ctx, body);
    };

    root.append(ui.page({
      title: 'Service requests',
      subtitle: 'Bookings from your public booking page, triaged into jobs',
      className: 'is-reading crm-page',
    }, seg, body));
    draw();

    // Keep the inbox live; leave the setup form alone while it is being edited.
    return store.on('*', (e) => {
      if (!['leads', 'settings'].includes(e.coll)) return;
      seg.querySelector('[data-id=inbox] .segment-count')?.replaceChildren(String(count()));
      if (view === 'inbox') inboxView(ctx, body);
    });
  },
};
