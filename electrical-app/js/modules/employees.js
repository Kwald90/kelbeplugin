// Employees (S20): staff list, roles, licences, rates, PINs; detail with certs, time, schedule, SOP acks.
// Release 1 (docs/releases/r1-get-paid.md 2.3, 6.4; docs/office/job-costing.md): hire date, bill rate,
// the truck clock-ins take (defaultEquipmentId), burden overrides, and the wage history: "New rate
// from <date>" adds to rateHistory and leaves the cost of earlier days alone (rateCents stays the
// rate in force today). Wages, history and burden are money: managers who see money only.
//
// Apple-style (docs/ux/flow-guide.md): the list is search + Active/All + inset rows (swipe to call);
// a person is an info list with sections as groups, Edit in the nav bar, edits in sheets.
import { ROLES } from '../auth.js';
import { entryHours } from '../lib/money.js';
import { burdenRate, rateOn, pctText } from '../lib/burden.js';
import { costingRules } from './reports.js';
import { weekStart, addDays } from './schedule.js';
import { sopRev, ackRev } from './sops.js';
import { loadCss, avatar } from '../lib/planning-ui.js';
import { rangeLabel } from '../lib/schedule.js';

const COLORS = ['#8a5a00', '#1f5fb8', '#1d7044', '#7a3fb0', '#b42318', '#0f7b8a', '#c25e00', '#5f5a51'];

/** The licence state for a row: null when fine or not set, else a badge. */
function licenceFlag(ui, expiry, prefix = '') {
  if (!expiry) return null;
  const d = ui.daysUntil(expiry);
  if (d < 0) return ui.badge(`${prefix}expired`, 'danger');
  if (d <= 30) return ui.badge(`${prefix}${d}d left`, 'warning');
  return null;
}

function employeeForm(ctx, emp, onSaved) {
  const { store, ui, auth } = ctx;
  const mgr = auth.isManager();
  const me = auth.current();
  const money = mgr && auth.seesMoney?.();
  const b = emp?.burden || {};
  // only owners can make or edit owners/admins
  const roleOpts = Object.entries(ROLES).filter(([k]) => me.role === 'owner' || !['owner', 'admin'].includes(k) || emp?.role === k)
    .map(([value, r]) => ({ value, label: r.label }));
  return ui.formSheet({
    title: emp ? `Edit ${emp.name}` : 'New employee',
    submitLabel: emp ? 'Save' : 'Add employee',
    fields: [
      { label: 'Full name', name: 'name', value: emp?.name, required: true, span: true },
      { label: 'Role', name: 'role', type: 'select', value: emp?.role || 'electrician', options: roleOpts, hint: mgr ? null : 'Managers only' },
      { label: 'Hourly rate (cost)', name: 'rateCents', type: 'money', value: emp?.rateCents ?? 0 },
      { label: 'Email', name: 'email', type: 'email', value: emp?.email },
      { label: 'Phone', name: 'phone', type: 'tel', value: emp?.phone },
      { label: 'Licence no.', name: 'licenceNo', value: emp?.licenceNo },
      { label: 'Payroll ID', name: 'payrollId', value: emp?.payrollId, hint: 'Employee ID in Wagepoint or QuickBooks, for payroll exports' },
      { label: 'Licence expiry', name: 'licenceExpiry', type: 'date', value: emp?.licenceExpiry },
      { label: 'PIN (4 digits, optional)', name: 'pin', value: emp?.pin, placeholder: '••••', hint: 'Asked when switching to this user' },
      { label: 'Colour', name: 'color', type: 'color', value: emp?.color || COLORS[store.count('employees') % COLORS.length] },
      { label: 'Active', name: 'active', type: 'checkbox', value: emp ? emp.active !== false : true },
      ...(mgr ? [{ label: 'Hire date', name: 'hireDate', type: 'date', value: emp?.hireDate || '', hint: 'Vacation pay goes up on the fifth anniversary' }] : []),
      ...(mgr ? [{ label: 'Truck they drive', name: 'defaultEquipmentId', type: 'select', value: emp?.defaultEquipmentId || '', options: ui.recordOptions(store.list('equipment', (q) => q.active !== false && q.kind === 'truck'), 'name', '— none —'), hint: 'Clock-ins charge this truck to the job' }] : []),
      ...(money ? [
        { label: 'T&M bill rate (optional)', name: 'billRateCents', type: 'money', value: emp?.billRateCents ?? null, hint: 'Overrides the company labour rate on T&M invoices' },
        { label: 'Vacation pay % (blank = the rule)', name: 'burden.vacationPct', type: 'number', step: '0.01', min: '0', value: b.vacationPct ?? '' },
        { label: 'Holiday pay % (blank = the rule)', name: 'burden.holidayPct', type: 'number', step: '0.01', min: '0', value: b.holidayPct ?? '' },
        { label: 'WCB % (blank = the company rate)', name: 'burden.wcbPct', type: 'number', step: '0.01', min: '0', value: b.wcbPct ?? '' },
        { label: 'Non-productive % (blank = company)', name: 'burden.nonProductivePct', type: 'number', step: '0.1', min: '0', value: b.nonProductivePct ?? '' },
        { label: 'Paid hours a year (blank = company)', name: 'burden.annualHours', type: 'number', step: '1', min: '0', value: b.annualHours ?? '' },
        { label: 'Benefits per hour (optional)', name: 'burden.benefitsCentsPerHour', type: 'money', value: b.benefitsCentsPerHour ?? null },
      ] : []),
    ],
    danger: emp && mgr && emp.id !== me.id ? { label: 'Delete', onClick: async () => {
      if (store.count('timeEntries', (t) => t.employeeId === emp.id)) { store.update('employees', emp.id, { active: false }); ui.toast(`${emp.name} has time on record, so they were deactivated instead`); return; }
      store.remove('employees', emp.id); ui.toast('Employee deleted'); ctx.nav('#/employees');
    } } : null,
    onSubmit(v, form) {
      if (v.pin && !/^\d{4}$/.test(v.pin)) { ui.toast('PIN must be exactly 4 digits', 'error'); return false; }
      if (!mgr) { delete v.role; delete v.rateCents; delete v.pin; delete v.payrollId; delete v.hireDate; delete v.defaultEquipmentId; }
      Object.assign(v, burdenFields(v, form, emp, money));
      if (v.hireDate === '') v.hireDate = null;
      if (v.defaultEquipmentId === '') v.defaultEquipmentId = null;
      // A changed wage in this form is the rate from today on; the history keeps earlier days.
      if (money && emp && v.rateCents != null && v.rateCents !== emp.rateCents) v.rateHistory = withRate(emp, ui.today(), v.rateCents);
      if (v.payrollId != null) v.payrollId = String(v.payrollId).trim().slice(0, 64);
      if (emp && emp.id === me.id && v.role && v.role !== emp.role && ['owner', 'admin'].includes(emp.role) && !['owner', 'admin'].includes(v.role)) {
        const admins = store.count('employees', (e) => e.active !== false && ['owner', 'admin'].includes(e.role));
        if (admins <= 1) { ui.toast('You are the last owner/admin; keep that role', 'error'); return false; }
      }
      const saved = emp ? store.update('employees', emp.id, v) : store.add('employees', v);
      if (emp && (v.role !== emp.role || v.pin !== emp.pin)) store.log('permission-change', `${saved.name}: role ${emp.role}→${saved.role}${v.pin !== emp.pin ? ', PIN changed' : ''}`, 'employees', saved.id);
      ui.toast(emp ? 'Saved' : `${saved.name} added`, 'success');
      onSaved?.(saved);
    },
  });
}

/** The burden overrides and bill rate from the form ('burden.x' fields; blank = the company default). */
function burdenFields(v, form, emp, money) {
  const out = {};
  for (const k of Object.keys(v)) if (k.startsWith('burden.')) delete v[k];
  if (!money) { delete v.billRateCents; return out; }
  const raw = (name) => String(form?.querySelector(`[name="${name}"]`)?.value ?? '').trim();
  const numOrNull = (name, cents = false) => {
    const r = raw(name);
    if (r === '') return null;
    const n = Number(r);
    return Number.isFinite(n) ? (cents ? Math.round(n * 100) : n) : null;
  };
  const hours = numOrNull('burden.annualHours');
  const burden = {
    vacationPct: numOrNull('burden.vacationPct'), holidayPct: numOrNull('burden.holidayPct'), wcbPct: numOrNull('burden.wcbPct'),
    nonProductivePct: numOrNull('burden.nonProductivePct'), annualHours: hours == null ? null : Math.round(hours),
    benefitsCentsPerHour: numOrNull('burden.benefitsCentsPerHour', true),
  };
  if (Object.values(burden).some((x) => x != null) || emp?.burden) out.burden = burden;
  out.billRateCents = numOrNull('billRateCents', true);
  return out;
}

/**
 * The rate history with a new rate from `from`: the current rate is kept from the hire date (or the
 * start) when there was no history yet, and a rate already on that day is replaced.
 */
export function withRate(emp, from, rateCents) {
  let list = Array.isArray(emp?.rateHistory) ? emp.rateHistory.slice() : [];
  if (!list.length && Number.isInteger(emp?.rateCents)) list.push({ from: /^\d{4}-\d{2}-\d{2}$/.test(emp.hireDate || '') && emp.hireDate < from ? emp.hireDate : '1900-01-01', rateCents: emp.rateCents });
  list = list.filter((r) => r.from !== from).concat({ from, rateCents }).sort((a, b) => String(a.from).localeCompare(String(b.from)));
  return list.slice(-200);
}

function newRateSheet(ctx, emp) {
  const { store, ui } = ctx;
  ui.formSheet({
    title: `New rate for ${emp.name}`,
    submitLabel: 'Add rate',
    fields: [
      { label: 'From', name: 'from', type: 'date', value: ui.today(), required: true },
      { label: 'Hourly rate (cost)', name: 'rateCents', type: 'money', value: emp.rateCents ?? 0, required: true },
    ],
    onSubmit(v) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v.from || '')) { ui.toast('Pick the date the rate starts', 'error'); return false; }
      const rateHistory = withRate(emp, v.from, v.rateCents);
      const current = rateOn(rateHistory, ui.today()) ?? v.rateCents;
      store.update('employees', emp.id, { rateHistory, rateCents: current }, { summary: `${emp.name}: new rate from ${v.from}` });
      ui.toast(`New rate from ${ui.fmtDate(v.from)}`, 'success');
    },
  });
}

/** Pay and burden on the employee page (managers who see money). */
function payCard(ctx, e) {
  const { store, ui } = ctx;
  const { h } = ui;
  const br = burdenRate(e, { rules: costingRules(store), settings: store.settings(), on: ui.today() });
  const hist = (e.rateHistory || []).slice().sort((a, b) => String(b.from).localeCompare(String(a.from)));
  const truck = e.defaultEquipmentId ? store.get('equipment', e.defaultEquipmentId) : null;
  const historySheet = () => ui.openSheet({ title: 'Rate history', subtitle: e.name,
    body: ui.listGroup({}, hist.map((r) => ui.listRow({ title: r.from === '1900-01-01' ? 'From the start' : `From ${ui.fmtDate(r.from)}`, value: `${ui.fmtMoney(r.rateCents)}/h` }))) });
  return [
    ui.listGroup({ header: 'Pay and burden', className: 'emp-pay',
      footer: `Vacation ${pctText(br.vacationPct)}, holiday ${pctText(br.holidayPct)}, statutory ${pctText(br.statutoryPct)} (CPP ${pctText(br.cppPct)}, EI ${pctText(br.eiPct)}, WCB ${pctText(br.wcbPct)}), non-productive ${pctText(br.nonProductivePct)}.` },
    ui.listRow({ icon: 'dollar', tone: 'green', title: 'Wage today', value: `${ui.fmtMoney(br.wageCents)}/h` }),
    ui.listRow({ icon: 'dollar-sign', tone: 'teal', title: 'Cost per paid hour', value: `${ui.fmtMoney(br.costPerPaidHourCents)}/h` }),
    ui.listRow({ icon: 'activity', tone: 'teal', title: 'Cost per productive hour', value: `${ui.fmtMoney(br.costPerProductiveHourCents)}/h` }),
    e.billRateCents ? ui.listRow({ icon: 'receipt', tone: 'blue', title: 'T&M bill rate', value: `${ui.fmtMoney(e.billRateCents)}/h` }) : null,
    ui.listRow({ icon: 'calendar', tone: 'orange', title: 'Hired', value: e.hireDate ? ui.fmtDate(e.hireDate) : 'Not set' }),
    truck ? ui.listRow({ icon: 'truck', tone: 'gray', title: 'Drives', value: truck.name }) : null,
    hist.length ? ui.listRow({ icon: 'clock', tone: 'gray', title: 'Rate history', value: String(hist.length), onClick: historySheet }) : null,
    ui.listRow({ icon: 'plus', tone: 'green', title: 'New rate from…', chevron: false, onClick: () => newRateSheet(ctx, e) })),
    br.warnings.length ? ui.listGroup({ header: 'Check the burden' }, br.warnings.map((w) => ui.listRow({ icon: 'alert', tone: 'orange', title: w, multiline: true }))) : null,
  ];
}

function listView(root, ctx) {
  const { store, ui, nav, auth } = ctx;
  const { h } = ui;
  const mgr = auth.isManager();
  const money = mgr && (auth.seesMoney?.() ?? true);
  let q = '', seg = 'active';
  const body = h('div', { class: 'emp-list' });
  const add = () => employeeForm(ctx, null, (e) => nav('#/employees/' + e.id));
  const draw = () => {
    const needle = q.trim().toLowerCase();
    const all = store.list('employees');
    const rows = all.filter((e) => (seg === 'all' || e.active !== false) && (!needle || [e.name, e.role, ROLES[e.role]?.label, e.email, e.phone, e.licenceNo].join(' ').toLowerCase().includes(needle)))
      .sort((a, b) => a.name.localeCompare(b.name));
    ui.clear(body);
    if (!rows.length) {
      body.append(ui.empty({ icon: 'id-card', title: needle ? 'Nobody matches' : 'No employees', text: needle ? 'Try a name, a role or a phone number.' : 'Add your crew to schedule them and track time.',
        action: mgr && !needle ? ui.button('Add employee', { variant: 'primary', icon: 'plus', onClick: add }) : null }));
      return;
    }
    const row = (e) => {
      const tel = e.phone ? String(e.phone).replace(/[^\d+]/g, '') : '';
      return ui.listRow({
        leading: avatar(ui, e), title: e.name, href: '#/employees/' + e.id, dataset: { emp: e.id },
        subtitle: [ROLES[e.role]?.label || e.role, e.active === false ? 'inactive' : null, e.phone || null].filter(Boolean).join(' · '),
        badge: licenceFlag(ui, e.licenceExpiry, 'licence '),
        value: money && e.rateCents ? `${ui.fmtMoney(e.rateCents)}/h` : null,
        swipe: [
          tel ? { label: 'Call', icon: 'phone', tone: 'success', onClick: () => { location.href = 'tel:' + tel; } } : null,
          e.email ? { label: 'Email', icon: 'mail', tone: 'info', onClick: () => { location.href = 'mailto:' + e.email; } } : null,
        ],
      });
    };
    const office = rows.filter((e) => ['owner', 'admin', 'office'].includes(e.role));
    const field = rows.filter((e) => !office.includes(e));
    if (needle) body.append(ui.listGroup({ header: `${rows.length} ${rows.length === 1 ? 'person' : 'people'}` }, rows.map(row)));
    else {
      if (field.length) body.append(ui.listGroup({ header: `Field crew · ${field.length}` }, field.map(row)));
      if (office.length) body.append(ui.listGroup({ header: `Office · ${office.length}` }, office.map(row)));
    }
    body.append(h('p', { class: 'ios-group-footer' }, 'Swipe a person left to call or email them.'));
  };
  const counts = () => { const all = store.list('employees'); return { active: all.filter((e) => e.active !== false).length, all: all.length }; };
  const segHost = h('div');
  const drawSeg = () => { const c = counts(); ui.clear(segHost).append(ui.segmented([{ id: 'active', label: 'Active', count: c.active }, { id: 'all', label: 'Everyone', count: c.all }], seg, (id) => { seg = id; draw(); }, { label: 'Which people', className: 'pl-seg' })); };
  root.append(ui.page({ title: 'Employees', subtitle: 'Crew, roles, licences and rates', className: 'is-reading emp-page',
    search: ui.searchField({ placeholder: 'Names, roles, phone numbers', label: 'Search employees', onInput: (v) => { q = v; draw(); } }),
  }, segHost, body, mgr && !ctx.readOnly ? ui.actionBar({ label: 'Add employee', icon: 'plus', onClick: add }) : null));
  drawSeg();
  draw();
  const off = store.on('employees', () => { drawSeg(); draw(); });
  return off;
}

function detailView(root, ctx, id) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const host = h('div');
  const back = { href: '#/employees', label: 'Employees' };
  const draw = () => {
    ui.clear(host);
    const e = store.get('employees', id);
    if (!e) return host.append(ui.page({ title: 'Not found', back }, ui.empty({ icon: 'user', title: 'This employee no longer exists', action: ui.button('All employees', { href: '#/employees' }) })));
    const canEdit = (auth.isManager() || auth.current().id === e.id) && !ctx.readOnly;
    const ws = weekStart(ui.today()), we = addDays(ws, 6);
    const week = store.list('timeEntries', (t) => t.employeeId === e.id && t.clockIn && ui.localDay(t.clockIn) >= ws && ui.localDay(t.clockIn) <= we);
    const weekHours = week.reduce((s, t) => s + entryHours(t), 0);
    const certs = store.list('certifications', (c) => c.employeeId === e.id);
    const upcoming = store.list('schedule', (s) => s.employeeId === e.id && s.date >= ui.today()).sort((a, b) => a.date.localeCompare(b.date) || String(a.startTime || '').localeCompare(String(b.startTime || ''))).slice(0, 10);
    const sops = store.list('sops');
    const required = sops.filter((s) => (s.requiredRoles || []).includes(e.role));
    const signed = required.filter((s) => (s.acks || []).some((a) => a.employeeId === e.id && ackRev(a) === sopRev(s))).length;
    const tel = e.phone ? String(e.phone).replace(/[^\d+]/g, '') : '';
    const lic = e.licenceExpiry ? ui.daysUntil(e.licenceExpiry) : null;
    const hours12 = (() => { try { return new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 !== false; } catch { return false; } })();

    const status = ui.statusCard({
      tone: weekHours > 40 ? 'warning' : lic != null && lic < 0 ? 'danger' : 'neutral', icon: 'clock', label: 'This week',
      eyebrow: `This week · ${ui.fmtDate(ws, { month: 'short', day: 'numeric' })} – ${ui.fmtDate(we, { month: 'short', day: 'numeric' })}`,
      title: `${ui.fmtHours(weekHours)}${weekHours > 40 ? ' · overtime' : ''}`,
      meta: `${week.length} shift${week.length === 1 ? '' : 's'} clocked${required.length ? ` · SOPs signed ${signed} of ${required.length}` : ''}`,
    });

    host.append(ui.page({
      title: e.name, subtitle: `${ROLES[e.role]?.label || e.role}${e.active === false ? ' · inactive' : ''}`, back, className: 'is-reading emp-page',
      trailing: canEdit ? [ui.navButton({ text: 'Edit', label: `Edit ${e.name}`, onClick: () => employeeForm(ctx, e) })] : [],
    },
    status,
    ui.listGroup({ header: 'Contact' },
      ui.listRow({ icon: 'phone', tone: 'green', title: e.phone || 'No phone', subtitle: e.phone ? 'Call' : null, href: tel ? 'tel:' + tel : null }),
      ui.listRow({ icon: 'mail', tone: 'blue', title: e.email || 'No email', subtitle: e.email ? 'Email' : null, href: e.email ? 'mailto:' + e.email : null }),
      ui.listRow({ icon: 'key', tone: 'gray', title: 'PIN', value: e.pin ? 'Set' : 'None' }),
      e.payrollId && auth.isManager() ? ui.listRow({ icon: 'id-card', tone: 'gray', title: 'Payroll ID', value: e.payrollId }) : null),
    ui.listGroup({ header: 'Licence and certifications', footer: certs.length ? null : 'Add certifications in Compliance.' },
      ui.listRow({ icon: 'id-card', tone: 'purple', title: 'Licence', subtitle: e.licenceNo || 'No number recorded', multiline: true,
        value: e.licenceExpiry ? ui.fmtDate(e.licenceExpiry, { month: 'short', day: 'numeric', year: 'numeric' }) : 'No expiry', badge: licenceFlag(ui, e.licenceExpiry) }),
      certs.map((c) => ui.listRow({ icon: 'shield-check', tone: 'teal', title: c.name, subtitle: [c.issuer, c.number].filter(Boolean).join(' · ') || null, multiline: true,
        value: c.expiry ? ui.fmtDate(c.expiry, { month: 'short', day: 'numeric', year: 'numeric' }) : 'No expiry', badge: licenceFlag(ui, c.expiry) })),
      ui.listRow({ icon: 'shield-check', tone: 'gray', title: 'Open compliance', href: '#/compliance?tab=certs' })),
    auth.isManager() && auth.seesMoney?.() ? payCard(ctx, e) : null,
    ui.listGroup({ header: 'Upcoming schedule', footer: upcoming.length ? null : 'Nothing scheduled.' },
      upcoming.map((s) => {
        const j = store.get('jobs', s.jobId);
        return ui.listRow({ icon: 'calendar', tone: 'red', title: j ? `${j.number} · ${j.title}` : 'Deleted job',
          subtitle: `${ui.fmtDate(s.date, { weekday: 'short', month: 'short', day: 'numeric' })}${s.startTime ? ` · ${rangeLabel(s, hours12)}` : ''}`,
          value: `${s.hours}h`, href: j ? '#/jobs/' + j.id : '#/schedule' });
      }),
      ui.listRow({ icon: 'calendar', tone: 'gray', title: 'Open schedule', href: `#/schedule?view=week` })),
    ui.listGroup({ header: `SOP acknowledgements${required.length ? ` · ${signed}/${required.length} required` : ''}`, footer: sops.length ? null : 'No SOPs yet.' },
      sops.map((s) => {
        const ack = (s.acks || []).filter((a) => a.employeeId === e.id).sort((a, b) => ackRev(b) - ackRev(a))[0];
        const isReq = (s.requiredRoles || []).includes(e.role);
        return ui.listRow({ icon: 'book', tone: 'orange', title: s.title, subtitle: `v${sopRev(s)}${isReq ? ' · required' : ''}`, href: '#/sops/' + s.id,
          badge: ack && ackRev(ack) === sopRev(s) ? ui.badge(`signed ${ui.fmtDate(ack.at)}`, 'success') : ack ? ui.badge(`v${ackRev(ack)} only`, 'warning') : isReq ? ui.badge('not signed', 'danger') : ui.badge('optional', 'neutral') });
      }))));
    return undefined;
  };
  root.append(host);
  draw();
  const offs = ['employees', 'certifications', 'timeEntries', 'schedule', 'sops', 'equipment', 'settings', 'rules'].map((c) => store.on(c, draw));
  return () => offs.forEach((f) => f());
}

export default {
  id: 'employees',
  title: 'Employees',
  icon: 'id-card',
  group: 'people',
  perm: 'employees',
  render(root, ctx) {
    loadCss('css/planning.css');
    return ctx.params[0] ? detailView(root, ctx, ctx.params[0]) : listView(root, ctx);
  },
};
