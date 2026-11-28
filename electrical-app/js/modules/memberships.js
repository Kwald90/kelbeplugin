// Residential service plans / memberships (#/memberships): recurring plans the shop sells to
// homeowners — an annual electrical safety plan, priority service, a member discount.
//   #/memberships?tab=plans      the plan list (office)
//   #/memberships?tab=renewals   plans coming up for renewal (office)
// Pure logic: js/lib/memberships.js. The recurring-billing cousin of Service agreements
// (js/modules/service.js). Local-first: a plan always tracks its status and renewal date by hand.
// When the company has connected its own Stripe (Integrations), a plan can also be put on a Stripe
// subscription — the server creates/cancels it and the company's Stripe webhook keeps the status in
// step. Without Stripe it is a manual record and the billing rows explain that.
// Apple-style flow (docs/ux/flow-guide.md): segments, a renewals status card, inset grouped rows,
// edits in sheets, New plan in the action bar.
import {
  newMembership, CADENCES, MEMBERSHIP_STATUSES, cadenceLabel, nextRenewal, renewPatch,
  isDueForRenewal, statusTone, membershipLabel, isBilledByStripe,
} from '../lib/memberships.js';
import { moneyFormatter } from '../lib/money.js';
import { api, available } from './integrations.js';
import { moreFields } from './clients.js';

export const REFRESH_ICON = '<path d="M20 11a8 8 0 00-14.6-4.5L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0014.6 4.5L20 16"/><path d="M20 21v-5h-5"/>';

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/service.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/service.css';
  document.head.append(link);
}

export default {
  id: 'memberships',
  title: 'Service plans',
  icon: REFRESH_ICON, // no 'refresh' glyph in icons.js (shared); module icons may be SVG markup
  group: 'work',
  perm: 'clients',
  render(root, ctx) {
    loadCss();
    return home(root, ctx);
  },
};

const clientName = (store, id) => (id ? store.get('clients', id)?.name || '—' : '—');
const STATUS_LABEL = { pending: 'Pending', active: 'Active', paused: 'Paused', cancelled: 'Cancelled' };
const priceLine = (money, m) => (m.priceCents == null ? null : `${money(m.priceCents)}/${m.cadence === 'monthly' ? 'mo' : 'yr'}`);

function home(root, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const TABS = ['plans', 'renewals'];
  let tab = TABS.includes(ctx.query.tab) ? ctx.query.tab : 'plans';
  let q = '';
  const segHost = h('div');
  const body = h('div', { class: 'sv-body' });
  const dueCount = () => store.list('serviceMemberships', (m) => m.status === 'active' && isDueForRenewal(m, ui.today())).length;
  const searchEl = ui.searchField({ placeholder: 'Customers and plans', label: 'Search service plans', onInput: (v) => { q = v; draw(); } });
  const draw = () => {
    ui.clear(segHost).append(ui.segmented([{ id: 'plans', label: 'Plans', count: store.count('serviceMemberships') }, { id: 'renewals', label: 'Renewals', count: dueCount() || null }], tab,
      (t) => { tab = t; history.replaceState(null, '', `#/memberships?tab=${t}`); draw(); }, { label: 'Service plans view', className: 'sv-seg' }));
    // Search only helps once the list is long, and only on the plan list.
    searchEl.hidden = !(tab === 'plans' && store.count('serviceMemberships') > 8);
    ui.clear(body);
    try { ({ plans: plansTab, renewals: renewalsTab }[tab])(body, ctx, { q: searchEl.hidden ? '' : q }); }
    catch (e) { console.error(e); body.append(ui.empty({ icon: 'alert', title: 'Something went wrong', text: e.message })); }
  };
  root.append(ui.page({
    title: 'Service plans',
    subtitle: 'Recurring memberships you sell to homeowners',
    className: 'is-reading sv-page',
    search: searchEl,
  }, segHost, body, ui.actionBar({ label: 'New plan', icon: 'plus', onClick: () => editMembership(ctx) })));
  draw();
  const off = store.on('serviceMemberships', () => { if (!document.querySelector('.sheet, .dialog')) draw(); });
  return () => off();
}

// ---------- plans ----------
function plansTab(el, ctx, { q }) {
  const { store, ui } = ctx;
  const money = moneyFormatter(store.settings());
  const term = String(q || '').trim().toLowerCase();
  const all = store.list('serviceMemberships');
  const rows = all.filter((m) => !term || [clientName(store, m.clientId), membershipLabel(m), m.notes].join(' ').toLowerCase().includes(term))
    .sort((a, b) => String(a.renewalDate || '').localeCompare(String(b.renewalDate || '')));
  if (!all.length) {
    el.append(ui.empty({ icon: REFRESH_ICON, title: 'No service plans yet', text: 'Sell a recurring plan — an annual safety inspection, priority dispatch, a member discount — and bill it monthly or yearly. Connect Stripe to charge it automatically.' }));
    return;
  }
  if (!rows.length) { el.append(ui.empty({ icon: 'search', title: 'No plans match', text: 'Try a customer or a plan name.', compact: true })); return; }
  const row = (m) => ui.listRow({
    icon: REFRESH_ICON, tone: m.status === 'active' ? 'green' : m.status === 'paused' ? 'orange' : 'gray',
    title: clientName(store, m.clientId),
    subtitle: [membershipLabel(m), cadenceLabel(m.cadence), m.renewalDate ? `renews ${ui.fmtDate(m.renewalDate, { month: 'short', day: 'numeric', year: 'numeric' })}` : null, isBilledByStripe(m) ? 'Stripe' : 'manual billing'].filter(Boolean).join(' · '),
    value: priceLine(money, m), badge: m.status === 'active' ? null : ui.badge(STATUS_LABEL[m.status] || m.status || 'pending', statusTone(m.status)),
    onClick: () => editMembership(ctx, m.id), dataset: { membership: m.id },
  });
  for (const st of ['active', 'pending', 'paused', 'cancelled']) {
    const list = rows.filter((m) => (m.status || 'pending') === st);
    if (list.length) el.append(ui.listGroup({ header: `${STATUS_LABEL[st]} · ${list.length}` }, list.map(row)));
  }
  const other = rows.filter((m) => !MEMBERSHIP_STATUSES.includes(m.status || 'pending'));
  if (other.length) el.append(ui.listGroup({ header: `Other · ${other.length}` }, other.map(row)));
}

function editMembership(ctx, id = null) {
  const { store, ui } = ctx;
  const clients = store.list('clients').sort((a, b) => a.name.localeCompare(b.name));
  const m = id ? store.get('serviceMemberships', id) : newMembership({ by: store.actorId, startDate: ui.today() });
  if (!m) { ui.toast('That plan is gone.', 'error'); return; }
  ui.formSheet({
    title: id ? 'Edit plan' : 'New plan',
    fields: [
      { label: 'Customer', name: 'clientId', type: 'select', rank: 'clients', required: true, value: m.clientId || '', options: [{ value: '', label: '— choose —' }, ...ui.recordOptions(clients)] },
      { label: 'Plan name', name: 'planName', value: m.planName, span: true, placeholder: 'Home Safe — annual electrical plan' },
      { label: 'Billing', name: 'cadence', type: 'select', value: m.cadence || 'annual', options: CADENCES.map((c) => ({ value: c.id, label: c.label })) },
      { label: 'Price per cycle', name: 'priceCents', type: 'money', value: m.priceCents },
      { label: 'Status', name: 'status', type: 'select', value: m.status || 'pending', options: MEMBERSHIP_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] || s })) },
      moreFields(ui, [
        { label: 'Member discount %', name: 'discountPct', type: 'number', min: '0', max: '100', value: m.discountPct ?? '' },
        { label: 'Start date', name: 'startDate', type: 'date', value: m.startDate || ui.today() },
        { label: 'Renews on', name: 'renewalDate', type: 'date', value: m.renewalDate || '', hint: 'Left blank, it is set one cycle after the start' },
        { label: 'Perks (one per line)', name: 'perks', type: 'textarea', value: (m.perks || []).join('\n'), span: true, placeholder: 'Priority dispatch\nAnnual safety inspection\nNo overtime rates' },
        { label: 'Notes', name: 'notes', type: 'textarea', value: m.notes, span: true },
      ], { label: 'Dates, discount, perks and notes', open: Boolean(id && ((m.perks || []).length || m.notes || m.discountPct != null)) }),
    ],
    submitLabel: id ? 'Save' : 'Create plan',
    danger: id ? { label: 'Delete', onClick: () => { store.remove('serviceMemberships', id); ui.toast('Plan deleted'); } } : null,
    extra: id ? billingControls(ctx, m) : null,
    onSubmit: (v) => {
      if (!v.clientId) { ui.toast('Pick a customer', 'error'); return false; }
      const cadence = CADENCES.some((c) => c.id === v.cadence) ? v.cadence : 'annual';
      const start = v.startDate || m.startDate || null;
      const perks = String(v.perks || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 50);
      const discountPct = v.discountPct === '' || v.discountPct == null ? null : Math.max(0, Math.min(100, Number(v.discountPct)));
      const patch = {
        clientId: v.clientId, planName: v.planName || 'Membership plan', cadence,
        priceCents: v.priceCents ?? null, discountPct, perks, status: v.status,
        startDate: start, renewalDate: v.renewalDate || nextRenewal(start, cadence) || null, notes: v.notes || '',
      };
      if (id) store.update('serviceMemberships', id, patch);
      else store.add('serviceMemberships', { ...m, ...patch });
      ui.toast(id ? 'Plan saved' : 'Plan created', 'success');
    },
  });
}

// ---------- Stripe billing controls (shown when editing an existing plan) ----------
function billingControls(ctx, m) {
  const { ui } = ctx;
  const { h } = ui;
  const host = h('div');
  const group = (footer, ...rows) => ui.listGroup({ header: 'Recurring billing', footer, className: 'sv-billing' }, ...rows);
  const render = (state) => {
    ui.clear(host);
    if (state === 'loading') { host.append(group(null, ui.listRow({ title: 'Checking billing…' }))); return; }
    if (!state?.payments) {
      host.append(group('Stripe is not connected, so this plan is tracked by hand — update the status and renewal date above as you bill it.',
        ui.listRow({ icon: 'link', tone: 'blue', title: 'Connect Stripe in Integrations', subtitle: 'Charge plans automatically', href: '#/integrations' })));
      return;
    }
    if (isBilledByStripe(m)) {
      host.append(group(null,
        ui.listRow({ icon: 'dollar', tone: 'green', title: 'Billed on Stripe', subtitle: `Subscription ${String(m.stripeSubscriptionId).slice(0, 18)}…${m.billingStatus ? ` · status ${m.billingStatus}` : ''}`, multiline: true }),
        ui.listRow({ title: 'Cancel Stripe billing', danger: true, onClick: () => cancelBilling(ctx, m, host) })));
      return;
    }
    if (m.priceCents == null || m.priceCents < 50 || !m.clientId) {
      host.append(group(null, ui.listRow({ icon: 'info', tone: 'gray', title: 'Set a customer and a price (at least $0.50), then save, to bill this plan through Stripe.', multiline: true })));
      return;
    }
    host.append(group('Stripe opens a secure checkout page for the customer to enter their card, then bills every cycle.',
      ui.listRow({ icon: 'dollar', tone: 'green', title: 'Set up Stripe billing', onClick: () => startBilling(ctx, m, host) })));
  };
  render('loading');
  Promise.resolve(available()).then((a) => render(a)).catch(() => render(null));
  return h('div', { class: 'sv-sheet' }, host);
}

async function startBilling(ctx, m, host) {
  const { ui } = ctx;
  try {
    const r = await api('/integrations/stripe/membership-subscription', { method: 'POST', body: { membershipId: m.id } });
    if (r?.checkoutUrl) {
      window.open(r.checkoutUrl, '_blank', 'noopener,noreferrer');
      ui.toast('Stripe checkout opened. Billing starts once the customer pays.', 'success');
    } else ui.toast('Stripe did not return a checkout page.', 'error');
  } catch (e) {
    ui.toast(e.message || 'Could not start Stripe billing.', 'error');
  }
}

async function cancelBilling(ctx, m, host) {
  const { ui } = ctx;
  if (!(await ui.confirmDialog('Cancel the Stripe subscription for this plan? The customer will not be billed again.', { okLabel: 'Cancel billing' }))) return;
  try {
    await api('/integrations/stripe/membership-cancel', { method: 'POST', body: { membershipId: m.id } });
    ui.toast('Stripe billing cancelled.', 'success');
  } catch (e) {
    ui.toast(e.message || 'Could not cancel Stripe billing.', 'error');
  }
}

// ---------- renewals ----------
function markRenewed({ store, ui }, m) {
  store.update('serviceMemberships', m.id, { ...renewPatch(m), lastPaymentAt: new Date().toISOString() });
  ui.toast(`Renewed to ${ui.fmtDate(nextRenewal(m.renewalDate, m.cadence))}.`, 'success');
}

/** A renewal in a sheet: what renews and when, with Mark renewed (manual plans) as the one action. */
function renewalSheet(ctx, m) {
  const { store, ui } = ctx;
  const { h } = ui;
  const money = moneyFormatter(store.settings());
  const stripe = isBilledByStripe(m);
  const s = ui.openSheet({
    title: clientName(store, m.clientId), subtitle: membershipLabel(m),
    body: h('div', { class: 'sv-sheet' },
      ui.listGroup({ className: 'sv-facts', footer: stripe ? 'Stripe renews this plan by itself.' : `Marking it renewed moves the renewal date to ${ui.fmtDate(nextRenewal(m.renewalDate, m.cadence))}.` },
        ui.listRow({ title: 'Renews', value: m.renewalDate ? ui.fmtDate(m.renewalDate) : '—' }),
        ui.listRow({ title: 'Billing', value: cadenceLabel(m.cadence) }),
        priceLine(money, m) ? ui.listRow({ title: 'Price', value: priceLine(money, m) }) : null,
        ui.listRow({ title: 'Paid by', value: stripe ? 'Stripe' : 'Manual' })),
      ui.listGroup({}, ui.listRow({ icon: 'edit', tone: 'gray', title: 'Edit plan', onClick: () => { s.close(); editMembership(ctx, m.id); } }))),
    actions: stripe ? [] : [h('span', { class: 'grow' }), ui.button('Close', { variant: 'ghost', onClick: () => s.close() }),
      ui.button('Mark renewed', { variant: 'primary', icon: 'check', onClick: () => { s.close(); markRenewed(ctx, m); } })],
  });
}

function renewalsTab(el, ctx) {
  const { store, ui } = ctx;
  const today = ui.today();
  const all = store.list('serviceMemberships', (m) => m.status === 'active');
  const due = all.filter((m) => isDueForRenewal(m, today)).sort((a, b) => String(a.renewalDate).localeCompare(String(b.renewalDate)));
  const soon = all.filter((m) => !isDueForRenewal(m, today) && m.renewalDate && m.renewalDate <= ui.today(30)).sort((a, b) => String(a.renewalDate).localeCompare(String(b.renewalDate)));
  el.append(ui.statusCard({
    tone: due.length ? 'warning' : 'success', icon: due.length ? 'alert' : 'check', eyebrow: 'Renewals', label: 'Renewals',
    title: due.length ? `${due.length} plan${due.length === 1 ? '' : 's'} due to renew` : 'Nothing due to renew',
    meta: soon.length ? `${soon.length} more in the next 30 days` : 'No other active plans renew in the next 30 days.',
  }));
  if (!due.length && !soon.length) return;
  const money = moneyFormatter(store.settings());
  const row = (m, overdue) => ui.listRow({
    icon: REFRESH_ICON, tone: overdue ? 'red' : 'orange',
    title: clientName(store, m.clientId), subtitle: [membershipLabel(m), `renews ${ui.fmtDate(m.renewalDate, { month: 'short', day: 'numeric' })}`, priceLine(money, m)].filter(Boolean).join(' · '),
    badge: isBilledByStripe(m) ? ui.badge('Stripe', 'info') : overdue ? ui.badge('Due', 'danger') : null,
    onClick: () => renewalSheet(ctx, m), dataset: { renewal: m.id },
    swipe: isBilledByStripe(m) ? [] : [{ label: 'Renewed', icon: 'check', tone: 'success', onClick: () => markRenewed(ctx, m) }],
  });
  if (due.length) el.append(ui.listGroup({ header: `Due now · ${due.length}`, footer: 'Tap a plan to mark it renewed, or swipe it left.' }, due.map((m) => row(m, true))));
  if (soon.length) el.append(ui.listGroup({ header: `Coming up · ${soon.length}` }, soon.map((m) => row(m, false))));
}
