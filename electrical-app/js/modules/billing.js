// Billing (#/billing): the company's Fishtape plan, trial, seats and price, Stripe Checkout
// to subscribe or change plan, and the Stripe customer portal. Owners and admins only
// (the server checks too). Prices and tiers come from plans.js; Enterprise is "Let's talk".
// No DOM work at import time: the public pricing page imports FEATURE_LABELS from here.
import { PLANS, PLAN_IDS, FEATURE_PLAN, priceCents, periodOf, extraUserCents, planRank } from '../plans.js';
import { apiFetch } from '../session.js';
import { openExternal, sellsPlans } from '../lib/native.js';
import { trialDaysLeft } from '../lib/trial.js';

/** Plain names for plans.js feature keys (pricing page and this screen). */
export const FEATURE_LABELS = {
  dashboard: 'Dashboard', clients: 'Clients', leads: 'Leads pipeline', jobs: 'Jobs', schedule: 'Schedule', estimates: 'Estimates',
  invoices: 'Invoices', employees: 'Employees', time: 'Time clock', sops: 'SOPs', calcs: 'CEC calculators', bending: 'Pipe bending',
  wireruns: 'Wire runs', settings: 'Settings', billing: 'Billing', help: 'Help center and support', drawings: 'Concept drawings and takeoff', panels: 'Panel schedules', inventory: 'Inventory',
  walkthroughs: 'Site photo walkthroughs', assemblies: 'Assembly estimating', service: 'Service agreements & site assets', testing: 'Test & commissioning reports', pricelists: 'Supplier price-list import',
  labour: 'Labour levels & apprentice hours',
  compliance: 'Permits and inspections', sequences: 'Follow-up sequences', security: 'Security audit', 'drawings.rooms': 'Auto-place boxes in rooms',
  'wireruns.trace': 'Trace wire runs on drawings', portal: 'Client portal', leadsite: 'Lead-capture website', 'payments.online': 'Online invoice payments', 'integrations.email': 'Email (Resend)',
  api: 'API access',
  'integrations.sms': 'SMS (Twilio)', 'integrations.facebook': 'Facebook Lead Ads', 'locations.multi': 'Multiple stock locations',
  sso: 'Single sign-on', 'setup.service': 'Setup done for you',
  quickbooks: 'QuickBooks Online sync', purchasing: 'Supplier bills and purchase orders',
  books: 'Period lock, payroll runs and the rules table', tickets: 'Signed field tickets', reports: 'Job costing and reports',
  'reports.wip': 'WIP (over and under billing) report', monthend: 'Month-end cutoff export',
};

/** Features a plan adds over the one below it. */
export function featuresAddedBy(planId) {
  return Object.keys(FEATURE_PLAN).filter((f) => FEATURE_PLAN[f] === planId);
}

async function call(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['X-Fishtape'] = '1';
  let res;
  try {
    res = await apiFetch(path, { method, headers, credentials: 'include', cache: 'no-store', body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw Object.assign(new Error('You are offline. Billing needs a connection.'), { code: 'offline', status: 0 });
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw Object.assign(new Error(data?.error?.message || `Request failed (${res.status})`), { code: data?.error?.code || 'error', status: res.status });
  return data;
}

export default {
  id: 'billing',
  title: 'Billing',
  icon: 'dollar',
  group: 'admin',
  perm: 'settings',
  render(root, ctx) {
    const { ui, query, nav } = ctx;
    const { h } = ui;
    const body = h('div', { class: 'billing' }, ui.listGroup({}, ui.listRow({ title: 'Loading your plan…' })));
    root.append(ui.page({ title: 'Billing', subtitle: 'Your Fishtape plan, users and payments', className: 'is-reading billing-page' }, body));
    let info = null;
    let polls = 0;
    let timer = null;
    let shownPlan = false;

    const fmt = (cents) => ui.fmtMoney(cents, { whole: cents % 100 === 0 });
    const per = (plan) => (periodOf(plan) === 'year' ? '/year' : '/month');

    async function load() {
      try {
        info = await call('/api/v1/billing');
        draw();
        // #/billing?plan=<id> (the upgrade card's link) opens that plan.
        if (sellsPlans() && !shownPlan && query.plan && PLANS[query.plan]) { shownPlan = true; planSheet(query.plan); }
      } catch (e) {
        ui.clear(body);
        if (e.status === 401 || e.code === 'mfa_required' || e.code === 'mfa_enrolment_required') {
          body.append(ui.empty({ icon: 'lock', title: 'Sign in to manage billing', text: 'Billing lives on your Fishtape account online. Sign in (with two-step sign-in) to see your plan.', action: ui.button('Sign in', { variant: 'primary', onClick: () => nav('account') }) }));
        } else if (e.status === 403) {
          body.append(ui.empty({ icon: 'lock', title: 'Owners and admins only', text: e.message }));
        } else {
          body.append(ui.empty({ icon: 'alert', title: 'Billing is unavailable', text: e.message, action: ui.button('Try again', { onClick: load }) }));
        }
      }
    }

    /** The plan on top: trial, payment problem or the subscription, with the one action it needs. */
    function statusCardFor(i) {
      if (!sellsPlans()) {
        const left = i.onTrial && i.trialEndsAt ? (new Date(i.trialEndsAt) > new Date() ? trialDaysLeft(i) : -1) : null;
        return ui.statusCard({ tone: i.graceEndsAt ? 'warning' : 'info', icon: 'star', eyebrow: 'Your plan', title: i.planName,
          meta: i.graceEndsAt ? 'There is a problem with your company\'s account. Contact Fishtape support.'
            : left == null ? 'Set up for your whole company.' : left >= 0 ? `Trial: ${left} day${left === 1 ? '' : 's'} left` : 'Your trial has ended.' });
      }
      if (i.graceEndsAt) {
        return ui.statusCard({ tone: 'danger', icon: 'alert', eyebrow: i.planName, title: 'Your last payment failed',
          meta: `Update your card before ${ui.fmtDate(i.graceEndsAt)} to keep ${i.planName}. After that the account drops to ${PLANS.starter.name} (your data stays).`,
          action: i.hasCustomer ? ui.button('Update payment method', { variant: 'danger solid', size: 'lg', onClick: portal }) : null });
      }
      if (i.onTrial && i.trialEndsAt) {
        // Same count as the app-wide trial banner (lib/trial.js); -1 once the trial has ended.
        const left = new Date(i.trialEndsAt) > new Date() ? trialDaysLeft(i) : -1;
        return ui.statusCard({ tone: left < 0 || left <= 7 ? 'warning' : 'info', icon: 'clock', eyebrow: `${i.planName} · Trial`,
          title: left >= 0 ? `Free trial: ${left} day${left === 1 ? '' : 's'} left` : 'Your trial has ended',
          meta: left < 0 ? `You are on ${PLANS.starter.name} features. Pick a plan to unlock the rest.`
            // Self-serve sign-up: a trialing subscription that bills when the trial ends.
            : i.hasSubscription ? `You have ${i.planName} features. On ${ui.fmtDate(i.trialEndsAt)} your card is charged ${i.priceCents == null ? 'for your plan' : `${fmt(i.priceCents)} ${i.period === 'year' ? '/year' : '/month'} plus tax`}${i.deposit?.cents ? `, less your ${fmt(i.deposit.cents)} deposit` : ''}. Change plan or cancel before then.`
              : `You have ${i.planName} features until ${ui.fmtDate(i.trialEndsAt)}. Pick a plan to keep going.` });
      }
      return ui.statusCard({ tone: i.status === 'none' ? 'neutral' : 'success', icon: 'star', eyebrow: 'Your plan', title: i.planName,
        meta: i.status === 'none' ? 'Not subscribed' : `Subscription ${i.status.replace(/_/g, ' ')}${i.cancelAtPeriodEnd ? ', cancels at period end' : ''}` });
    }

    function draw() {
      ui.clear(body);
      const i = info;
      if (!sellsPlans()) {
        const has = (i.features || []).filter((f) => FEATURE_LABELS[f] && f !== 'billing');
        body.append(statusCardFor(i),
          ui.listGroup({ header: 'Your account', footer: 'Your company\'s plan can\'t be changed in this app.' },
            ui.listRow({ icon: 'users', tone: 'blue', title: 'Users', value: `${i.seats.used}${i.seats.included != null ? ` of ${i.seats.included}` : ''}` }),
            i.currentPeriodEnd ? ui.listRow({ icon: 'calendar', tone: 'red', title: 'Renews', value: ui.fmtDate(i.currentPeriodEnd) }) : null),
          ui.listGroup({ header: 'What your plan includes' },
            has.map((f) => ui.listRow({ leading: h('span', { class: 'billing-check', 'aria-hidden': 'true' }, ui.icon('check', 16)), title: FEATURE_LABELS[f], multiline: true }))));
        return;
      }
      const seatsOff = i.hasSubscription && i.seats.billed != null && (i.seats.included ?? 0) + i.seats.extra !== i.seats.billed;
      body.append(
        statusCardFor(i),
        ui.listGroup({ header: 'Your account', footer: i.stripeConfigured ? null : 'Online payment is not switched on for this server yet. Contact Fishtape to change plans.' },
          ui.listRow({ icon: 'star', tone: 'amber', title: 'Plan', value: i.planName, subtitle: i.onTrial ? 'Trial' : i.status === 'none' ? 'Not subscribed' : `Subscription ${i.status.replace(/_/g, ' ')}${i.cancelAtPeriodEnd ? ', cancels at period end' : ''}` }),
          ui.listRow({ icon: 'users', tone: 'blue', title: 'Users', value: `${i.seats.used}${i.seats.included != null ? ` of ${i.seats.included}` : ''}`,
            subtitle: i.seats.extra ? `${i.seats.extra} extra user${i.seats.extra === 1 ? '' : 's'} at ${fmt(extraUserCents(i.plan))}/month each` : 'Included in your plan' }),
          ui.listRow({ icon: 'dollar', tone: 'green', title: i.period === 'year' ? 'Yearly' : 'Monthly', value: i.priceCents == null ? 'Custom' : fmt(i.priceCents), subtitle: `${i.currency}, before tax` }),
          ui.listRow({ icon: 'calendar', tone: 'red', title: i.currentPeriodEnd ? 'Renews' : 'Billing', value: i.currentPeriodEnd ? ui.fmtDate(i.currentPeriodEnd) : '—' }),
          i.hasCustomer ? ui.listRow({ icon: 'receipt', tone: 'gray', title: 'Payment method and invoices', subtitle: 'In the Stripe billing portal', onClick: portal }) : null,
          seatsOff ? ui.listRow({ icon: 'users', tone: 'orange', title: `Bill for ${i.seats.used} users now`, onClick: syncSeats, chevron: false }) : null),
        ui.listGroup({ header: 'Plans', className: 'billing-plans',
          footer: `Prices in ${i.currency}, before GST/HST/PST. ${PLANS.business.name} includes ${PLANS.business.includedUsers} users; more are ${fmt(extraUserCents('business'))}/month each. Downgrading never deletes data: you keep reading everything.` },
        PLAN_IDS.map((id) => planRow(id))));
    }

    const isCurrent = (id) => (info.hasSubscription ? info.subscribedPlan === id : !info.onTrial && info.plan === id && info.status !== 'none');

    function planRow(id) {
      const p = PLANS[id];
      const contact = p.contactSales || p.priceCents == null;
      const row = ui.listRow({ title: p.name, subtitle: p.blurb, multiline: true, value: contact ? 'Custom' : `${fmt(p.priceCents)}${per(id)}`,
        badge: isCurrent(id) ? ui.badge('Your plan', 'success') : null, onClick: () => planSheet(id), dataset: { plan: id } });
      if (isCurrent(id)) row.classList.add('current');
      return row;
    }

    /** One plan: price, users, what it adds, and the button to choose it. */
    function planSheet(id) {
      const p = PLANS[id];
      const i = info;
      const current = isCurrent(id);
      const contact = p.contactSales || p.priceCents == null;
      const lower = planRank(id) < planRank(i.subscribedPlan || i.plan);
      // Features with a plain name (internal keys such as ai.assistant ride along with a named one).
      const added = featuresAddedBy(id).filter((f) => FEATURE_LABELS[f]);
      let action;
      if (contact) action = ui.button("Let's talk", { variant: 'primary', icon: 'mail', onClick: () => { s.close(); talk(); } });
      else if (current) action = ui.button('Your plan', { variant: 'secondary', disabled: true });
      else action = ui.button(i.hasSubscription ? (lower ? `Switch to ${p.name}` : `Upgrade to ${p.name}`) : `Choose ${p.name}`, {
        variant: lower ? 'secondary' : 'primary', disabled: !i.stripeConfigured, onClick: () => { s.close(); choose(id); },
      });
      const s = ui.openSheet({
        title: p.name, subtitle: p.blurb,
        body: h('div', { class: 'adm-sheet billing-plan', dataset: { plan: id } },
          h('div', { class: 'billing-price' }, contact ? 'Custom' : h('span', null, fmt(p.priceCents), h('small', null, ` ${per(id)}`))),
          ui.listGroup({},
            ui.listRow({ icon: 'users', tone: 'blue', title: p.includedUsers == null ? 'Users to suit you' : `${p.includedUsers} user${p.includedUsers === 1 ? '' : 's'} included`,
              subtitle: extraUserCents(id) ? `Then ${fmt(extraUserCents(id))}/user` : null }),
            !contact && extraUserCents(id) && i.seats.used > (p.includedUsers ?? Infinity) ? ui.listRow({ icon: 'dollar', tone: 'green', title: `With your ${i.seats.used} users`, value: `${fmt(priceCents(id, i.seats.used))}${per(id)}` }) : null),
          added.length ? ui.listGroup({ header: id !== 'starter' ? `Everything in ${PLANS[PLAN_IDS[planRank(id) - 1]].name}, plus` : 'Includes' },
            added.map((f) => ui.listRow({ leading: h('span', { class: 'billing-check', 'aria-hidden': 'true' }, ui.icon('check', 16)), title: FEATURE_LABELS[f], multiline: true }))) : null),
        actions: [ui.button('Close', { variant: 'ghost', onClick: () => s.close() }), h('span', { class: 'grow' }), action],
      });
    }

    async function choose(plan) {
      const p = PLANS[plan];
      if (info.hasSubscription) {
        const ok = await ui.confirmDialog(`Your subscription changes to ${p.name} now. Stripe prorates the difference on your next invoice.`, { title: `Switch to ${p.name}?`, okLabel: 'Switch plan', danger: false });
        if (!ok) return;
      }
      try {
        const r = await call('/api/v1/billing/checkout', { method: 'POST', body: { plan } });
        // Stripe Checkout: this tab on the web, a Safari sheet in the iOS app.
        if (r.url) { await openExternal(r.url, { onClose: load }); return; }
        ui.toast(`You are now on ${p.name}`, 'success');
        load();
      } catch (e) { ui.toast(e.message, 'error'); }
    }

    async function portal() {
      try { const r = await call('/api/v1/billing/portal', { method: 'POST' }); await openExternal(r.url, { onClose: load }); } catch (e) { ui.toast(e.message, 'error'); }
    }

    async function syncSeats() {
      try { const r = await call('/api/v1/billing/seats/sync', { method: 'POST' }); ui.toast(r.changed ? `Billing updated: ${r.extra} extra user(s)` : 'Billing already matches', 'success'); load(); } catch (e) { ui.toast(e.message, 'error'); }
    }

    function talk() {
      const company = (() => { try { return ctx.store.settings()?.company?.name || ''; } catch { return ''; } })();
      ui.formSheet({
        title: "Let's talk about Enterprise",
        fields: [
          { label: 'Your name', name: 'name', required: true },
          { label: 'Work email', name: 'email', type: 'email', required: true },
          { label: 'Company', name: 'company', value: company, required: true },
          { label: 'Phone', name: 'phone', type: 'tel' },
          { label: 'Team size', name: 'teamSize', type: 'select', options: [{ value: '', label: '—' }, '1-5', '6-15', '16-50', '51-200', '200+'] },
          { label: 'What do you need?', name: 'message', type: 'textarea', span: true },
        ],
        submitLabel: 'Send',
        onSubmit: (v) => {
          call('/api/v1/public/enterprise-leads', { method: 'POST', body: { name: v.name, email: v.email, company: v.company, phone: v.phone, teamSize: v.teamSize, message: v.message } })
            .then(() => ui.toast('Thanks. We will be in touch within one business day.', 'success'))
            .catch((e) => ui.toast(e.message, 'error'));
        },
      });
    }

    load().then(() => {
      if (query.checkout === 'done') {
        ui.toast('Thanks! Your plan updates as soon as Stripe confirms the payment.', 'success', 4000);
        // The webhook usually lands within seconds; check a few times.
        timer = setInterval(() => { if (++polls > 5 || (info && info.status !== 'none')) clearInterval(timer); else load(); }, 3000);
      } else if (query.checkout === 'cancelled') {
        ui.toast('Checkout cancelled. Nothing was charged.');
      }
    });
    return () => clearInterval(timer);
  },
};
