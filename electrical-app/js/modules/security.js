// Security audit: access review, activity log, security audit checklists.
import { ROLES, PERMS } from '../auth.js';
import { checklistCards, checklistProgress, newChecklistFromTemplate } from './compliance.js';
import { api } from '../session.js';
import { switchOn } from '../lib/modules.js';

export const SECURITY_TEMPLATES = [
  {
    title: 'Quarterly security review', items: [
      ['Every active user still works here and needs access', 'Access'],
      ['Owner/admin roles limited to the people who need them (2 or fewer)', 'Access'],
      ['Every user on a shared device has a PIN', 'Devices'],
      ['Backup exported in the last 30 days and stored off the device', 'Data'],
      ['Activity log reviewed for unusual deletes or failed sign-ins', 'Monitoring'],
      ['Customer data only on company-managed devices', 'Data'],
      ['Device OS and browser up to date', 'Devices'],
      ['Wi-Fi at the shop uses WPA2/WPA3 with a non-default password', 'Network'],
    ],
  },
  {
    title: 'New-hire onboarding', items: [
      ['Employee record created with the lowest role that fits the job', 'Access'],
      ['PIN set and shared with the employee only', 'Access'],
      ['Lockout/tagout and site SOPs assigned and acknowledged', 'Training'],
      ['Licence number and expiry recorded', 'Compliance'],
      ['Company device issued and logged (if any)', 'Devices'],
      ['Explained: no customer data on personal accounts', 'Data'],
    ],
  },
  {
    title: 'Leaver offboarding', items: [
      ['Employee marked inactive in the app', 'Access'],
      ['PIN cleared; signed out of every shared device', 'Access'],
      ['Company devices, keys and fobs returned', 'Devices'],
      ['Shared passwords they knew (Wi-Fi, supplier portals) rotated', 'Access'],
      ['Van inventory counted and transferred', 'Assets'],
      ['Open time entries closed and approved', 'Payroll'],
    ],
  },
  {
    title: 'Device check', items: [
      ['Screen lock with passcode or biometrics enabled', 'Devices'],
      ['Find My / remote wipe turned on', 'Devices'],
      ['OS updates current', 'Devices'],
      ['App added to Home Screen from the company URL only', 'Devices'],
      ['Persistent storage granted (Settings shows "persistent")', 'Data'],
      ['No unapproved apps with access to photos or files', 'Data'],
    ],
  },
];

const PERM_LABEL = {
  dashboard: 'Dashboard', clients: 'Clients', leads: 'Leads', sequences: 'Sequences', jobs: 'Jobs', schedule: 'Schedule',
  drawings: 'Drawings', estimates: 'Estimates', invoices: 'Invoices', inventory: 'Inventory', employees: 'Employees',
  time: 'Time clock', 'time-approve': 'Approve time', sops: 'SOPs', compliance: 'Compliance', security: 'Security',
  calcs: 'Calcs', panels: 'Panels', settings: 'Settings',
};

/** Findings from the access review, also used for the security score. */
export function accessFindings(store, daysUntil) {
  const emps = store.list('employees');
  const active = emps.filter((e) => e.active !== false);
  const out = [];
  const admins = active.filter((e) => e.role === 'owner' || e.role === 'admin');
  if (admins.length > 2) out.push({ tone: 'warning', text: `${admins.length} active owners/admins. Keep it to 2 or fewer.`, who: admins.map((e) => e.name).join(', ') });
  const noPin = active.filter((e) => !e.pin);
  if (noPin.length) out.push({ tone: 'warning', text: `${noPin.length === 1 ? `${noPin[0].name} has` : `${noPin.length} people have`} no PIN, so anyone holding the device can act as them${noPin.length > 1 ? `: ${noPin.map((e) => e.name).join(', ')}` : ''}.`, who: noPin.map((e) => e.name).join(', ') });
  for (const e of emps.filter((e) => e.active === false)) out.push({ tone: 'neutral', text: `${e.name} is inactive. Confirm devices and keys were returned.`, who: e.name, id: e.id });
  for (const e of active.filter((e) => e.licenceNo && e.licenceExpiry && daysUntil(e.licenceExpiry) < 0)) out.push({ tone: 'danger', text: `${e.name}'s licence expired ${-daysUntil(e.licenceExpiry)} days ago.`, who: e.name, id: e.id });
  return out;
}

export function securityScore(store, daysUntil) {
  let score = 100;
  for (const f of accessFindings(store, daysUntil)) score -= f.tone === 'danger' ? 12 : f.tone === 'warning' ? 6 : 2;
  for (const cl of store.list('checklists', (c) => c.kind === 'security')) {
    const p = checklistProgress(cl);
    score -= p.fail * 8 + (cl.completedAt ? 0 : p.open * 1);
  }
  const failedSignIns = store.count('auditLog', (a) => a.action === 'sign-in-failed' && daysUntil(a.at) > -30);
  score -= Math.min(15, failedSignIns * 3);
  return Math.max(0, Math.min(100, Math.round(score)));
}

export default {
  id: 'security',
  title: 'Security audit',
  icon: 'lock',
  group: 'admin',
  perm: 'security',
  render(root, ctx) {
    const { store, ui, auth } = ctx;
    const { h } = ui;
    // Access and Activity (the company audit log) are always here for owners; the
    // "Security checklist" switch in Settings → Modules only shows or hides the Audits tab.
    const TABS = [{ id: 'access', label: 'Access' }, { id: 'log', label: 'Activity' }];
    if (switchOn(store.settings(), 'security')) TABS.push({ id: 'audits', label: 'Audits' });
    let tab = TABS.some((t) => t.id === ctx.query.tab) ? ctx.query.tab : 'access';
    const filters = { user: '', action: '', coll: '', from: ui.today(-30), to: ui.today() };
    const head = h('div');
    const segHost = h('div', { class: 'sec-seg' });
    const body = h('div');
    let bar = null;
    let pageEl = null;
    const TONE_TILE = { danger: 'red', warning: 'orange', neutral: 'gray' };

    const empName = (() => { const m = Object.fromEntries(store.list('employees').map((e) => [e.id, e.name])); return (id) => (id ? m[id] || 'Removed user' : 'System'); })();

    function drawHead() {
      ui.clear(head);
      const score = securityScore(store, ui.daysUntil);
      const findings = accessFindings(store, ui.daysUntil);
      const failed = store.count('auditLog', (a) => a.action === 'sign-in-failed' && ui.daysUntil(a.at) > -30);
      const deletes = store.count('auditLog', (a) => a.action === 'delete' && ui.daysUntil(a.at) > -7);
      head.append(ui.statusCard({
        tone: score >= 85 ? 'success' : score >= 65 ? 'warning' : 'danger', icon: 'shield-check', eyebrow: 'Security score', label: 'Security score',
        title: `${score} out of 100`,
        meta: `${findings.length} access finding${findings.length === 1 ? '' : 's'} · ${failed} failed sign-in${failed === 1 ? '' : 's'} in 30 days · ${deletes} delete${deletes === 1 ? '' : 's'} in 7 days. From access findings and audit results.`,
        dataset: { securityScore: String(score) },
      }));
    }

    function roleMatrix() {
      const roles = Object.keys(ROLES);
      const yes = ui.icon('check', 16);
      const s = ui.openSheet({ title: 'What each role can do', wide: true,
        body: h('div', { class: 'table-wrap' }, h('table', { class: 'table perm-matrix' },
          h('thead', null, h('tr', null, h('th', null, 'Area'), roles.map((r) => h('th', { class: 'center' }, ROLES[r].label)))),
          h('tbody', null, PERMS.map((p) => h('tr', null, h('td', null, PERM_LABEL[p] || p),
            roles.map((r) => h('td', { class: 'center' }, ROLES[r].perms.includes(p) ? yes.cloneNode(true) : h('span', { class: 'muted', 'aria-label': 'no' }, '·')))))))),
        actions: [h('span', { class: 'grow' }), ui.button('Done', { variant: 'primary', onClick: () => s.close() })] });
    }

    function access() {
      const emps = store.list('employees').sort((a, b) => (a.active === false) - (b.active === false) || a.name.localeCompare(b.name));
      const findings = accessFindings(store, ui.daysUntil);
      body.append(
        ui.listGroup({ header: 'Findings', footer: findings.length ? null : 'No access findings. Nice.' },
          findings.length ? findings.map((f) => ui.listRow({ icon: f.tone === 'danger' ? 'alert' : 'info', tone: TONE_TILE[f.tone] || 'gray', title: f.text, multiline: true,
            badge: ui.badge(f.tone === 'danger' ? 'High' : f.tone === 'warning' ? 'Medium' : 'Low', f.tone === 'neutral' ? 'neutral' : f.tone),
            href: f.id ? `#/employees/${f.id}` : null }))
            : ui.listRow({ icon: 'check', tone: 'green', title: 'Nothing to fix' })),
        ui.listGroup({ header: `People and roles · ${emps.length}` },
          emps.length ? emps.map((e) => ui.listRow({
            leading: h('span', { class: 'avatar sec-avatar', style: { background: e.color || '#5f5a51' }, 'aria-hidden': 'true' }, ui.initials(e.name)),
            title: e.name, subtitle: `${ROLES[e.role]?.label || e.role} · ${(ROLES[e.role]?.perms || []).length} of ${PERMS.length} areas${e.pin ? ' · PIN set' : ''}`,
            badge: e.active === false ? ui.statusBadge('closed') : e.pin ? null : ui.badge('No PIN', 'warning'),
            href: `#/employees/${e.id}`, dataset: { employee: e.id },
          })) : ui.listRow({ title: 'No employees' })),
        ui.listGroup({},
          ui.listRow({ icon: 'grid', tone: 'blue', title: 'What each role can do', onClick: roleMatrix }),
          ui.listRow({ icon: 'id-card', tone: 'purple', title: 'Manage people', href: '#/employees' })));
    }

    function logRows() {
      return store.list('auditLog').filter((a) => {
        const day = ui.localDay(a.at);
        return (!filters.user || a.userId === filters.user || (filters.user === 'system' && !a.userId))
          && (!filters.action || a.action === filters.action)
          && (!filters.coll || a.collection === filters.coll)
          && (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to);
      }).sort((a, b) => (b.at || '').localeCompare(a.at || ''));
    }
    const actionTone = (a) => (/delete|failed|revoke|locked/.test(a) ? 'danger' : /create|add/.test(a) ? 'success' : 'neutral');
    const sourceSeg = () => (auth.synced ? h('div', { class: 'sec-source' }, ui.segmented([{ id: 'server', label: 'Company' }, { id: 'device', label: 'This device' }], source, (t) => { source = t; draw(); }, { label: 'Which log' })) : null);
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    // Signed in: the company's audit log from the server (every device, the API and agents),
    // newest first, 200 at a time. "This device" shows the local log.
    let source = auth.synced ? 'server' : 'device';
    function serverActivity() {
      const f = { action: '', coll: '' };
      let rows = [], cursor = null, loading = false;
      const host = h('div');
      const filterSheet = () => {
        const action = h('input', { class: 'input', value: f.action, placeholder: 'e.g. record.delete', 'aria-label': 'Action' });
        const coll = h('input', { class: 'input', value: f.coll, placeholder: 'e.g. invoices', 'aria-label': 'Area' });
        const s = ui.openSheet({ title: 'Filter the log', body: h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', null, 'Action'), action), h('label', { class: 'field' }, h('span', null, 'Area'), coll)),
          actions: [ui.button('Clear', { variant: 'ghost', onClick: () => { f.action = ''; f.coll = ''; s.close(); rows = []; cursor = null; load(); } }), h('span', { class: 'grow' }),
            ui.button('Show entries', { variant: 'primary', onClick: () => { f.action = action.value.trim(); f.coll = coll.value.trim(); s.close(); rows = []; cursor = null; load(); } })] });
      };
      body.append(sourceSeg(), host);
      const paint = (err) => {
        const filterText = [f.action, f.coll].filter(Boolean).join(' · ');
        h(ui.clear(host), null,
          ui.listGroup({},
            ui.listRow({ icon: 'filter', tone: 'gray', title: 'Filter', value: filterText || 'Everything', onClick: filterSheet }),
            rows.length ? ui.listRow({ icon: 'download', tone: 'blue', title: 'Export CSV', chevron: false, onClick: () => {
              ui.download(`audit-log-${ui.today()}.csv`, [['when', 'who', 'kind', 'action', 'area', 'record', 'detail'].join(','), ...rows.map((a) => [a.at, a.actorLabel, a.actorType, a.action, a.collection, a.recordId, a.summary].map(esc).join(','))].join('\n'), 'text/csv');
              store.log('export', `Audit log CSV (${rows.length} rows)`, 'auditLog');
            } }) : null),
          ui.listGroup({ header: err ? 'Not loaded' : loading && !rows.length ? 'Loading…' : `${rows.length} entries${cursor ? ' loaded' : ''}`, footer: err ? err.message : null, className: 'sec-log' },
            rows.length ? rows.map((a) => ui.listRow({
              title: a.summary || a.action, multiline: true, dataset: { audit: a.action },
              subtitle: [a.actorLabel || 'System', a.actorType && a.actorType !== 'user' ? a.actorType.replace('_', ' ') : null, a.collection, ui.fmtDateTime(a.at)].filter(Boolean).join(' · '),
              badge: ui.badge(a.action, actionTone(a.action)),
            })) : ui.listRow({ title: loading ? 'Loading…' : 'No matching entries' })),
          cursor ? ui.listGroup({}, ui.listRow({ title: 'Load more', chevron: false, onClick: load })) : null);
      };
      async function load() {
        loading = true; paint();
        const q = new URLSearchParams({ limit: '200' });
        if (f.action) q.set('action', f.action);
        if (f.coll) q.set('collection', f.coll);
        if (cursor) q.set('cursor', cursor);
        try {
          const r = await api.get(`/api/v1/auditLog?${q}`);
          rows = rows.concat(r.data || []); cursor = r.more ? r.cursor : null; loading = false; paint();
        } catch (e) { loading = false; paint(e.code === 'offline' ? new Error('Offline: the company log needs a connection. Switch to This device.') : e); }
      }
      load();
    }

    function activity() {
      if (source === 'server') return serverActivity();
      const all = store.list('auditLog');
      const uniq = (k) => [...new Set(all.map((a) => a[k]).filter(Boolean))].sort();
      const userOpts = [...store.list('employees').map((e) => ({ value: e.id, label: e.name })), { value: 'system', label: 'System' }];
      const filterSheet = () => {
        const sel = (label, key, opts) => h('label', { class: 'field' }, h('span', null, label), h('select', { 'aria-label': label, dataset: { key } },
          h('option', { value: '' }, `All ${label.toLowerCase()}s`), opts.map((o) => h('option', { value: o.value, selected: filters[key] === o.value }, o.label))));
        const date = (label, key) => h('label', { class: 'field' }, h('span', null, label), h('input', { type: 'date', value: filters[key], dataset: { key } }));
        const form = h('div', { class: 'form-grid' }, sel('User', 'user', userOpts), sel('Action', 'action', uniq('action').map((a) => ({ value: a, label: a }))),
          sel('Area', 'coll', uniq('collection').map((a) => ({ value: a, label: a }))), date('From', 'from'), date('To', 'to'));
        const s = ui.openSheet({ title: 'Filter the log', body: form,
          actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }), h('span', { class: 'grow' }), ui.button('Show entries', { variant: 'primary', onClick: () => {
            for (const el of form.querySelectorAll('[data-key]')) filters[el.dataset.key] = el.value;
            s.close(); drawLog();
          } })] });
      };
      const logHost = h('div');
      body.append(sourceSeg(), logHost);
      function drawLog() {
        ui.clear(logHost);
        const rows = logRows();
        const shown = rows.slice(0, 300);
        const filterText = [filters.user ? empName(filters.user === 'system' ? null : filters.user) : null, filters.action, filters.coll, `${filters.from || '…'} to ${filters.to || '…'}`].filter(Boolean).join(' · ');
        logHost.append(
          ui.listGroup({},
            ui.listRow({ icon: 'filter', tone: 'gray', title: 'Filter', value: filterText, onClick: filterSheet }),
            ui.listRow({ icon: 'download', tone: 'blue', title: 'Export CSV', chevron: false, onClick: () => exportCsv(rows) })),
          ui.listGroup({ header: `${rows.length} entries${rows.length > shown.length ? ` · showing latest ${shown.length}` : ''}`, className: 'sec-log' },
            shown.length ? shown.map((a) => ui.listRow({
              title: a.summary || a.action, multiline: true, dataset: { audit: a.action },
              subtitle: [empName(a.userId), a.collection, ui.fmtDateTime(a.at)].filter(Boolean).join(' · '),
              badge: ui.badge(a.action, a.action === 'delete' || a.action === 'sign-in-failed' ? 'danger' : a.action === 'create' ? 'success' : 'neutral'),
            })) : ui.listRow({ title: 'No activity in this range' })));
      }
      function exportCsv(rows) {
        const lines = [['when', 'user', 'action', 'area', 'record', 'detail'].join(',')];
        for (const a of rows) lines.push([a.at, empName(a.userId), a.action, a.collection, a.recordId, a.summary].map(esc).join(','));
        ui.download(`activity-log-${ui.today()}.csv`, lines.join('\n'), 'text/csv');
        store.log('export', `Activity log CSV (${rows.length} rows)`, 'auditLog');
      }
      drawLog();
    }

    function audits() {
      const rows = store.list('checklists', (c) => c.kind === 'security');
      body.append(checklistCards(ctx, rows, ui.empty({ icon: 'shield-check', title: 'No security audits yet', text: 'Run a quarterly review, or onboard and offboard people with a checklist.' })));
    }

    function draw() {
      drawHead();
      ui.clear(segHost).append(ui.segmented(TABS, tab, (t) => { tab = t; history.replaceState(null, '', `#/security${t === 'access' ? '' : `?tab=${t}`}`); draw(); }, { label: 'Security sections' }));
      ui.clear(body);
      ({ access, log: activity, audits })[tab]();
      // The one action: a new audit, on the Audits tab (appended to the page so it stays in reach).
      bar?.remove(); bar = null;
      if (tab === 'audits' && pageEl) { bar = ui.actionBar({ label: 'New audit', icon: 'plus', onClick: () => newChecklistFromTemplate(ctx, 'security', SECURITY_TEMPLATES) }); pageEl.append(bar); }
    }

    pageEl = ui.page({ title: 'Security audit', subtitle: `Who can do what, what they did, and how we check it · signed in as ${auth.current().name}`, className: 'is-reading sec-page' }, head, segHost, body);
    root.append(pageEl);
    draw();
    // the log redraws itself through its filters; redraw the rest on data change
    const offs = ['employees', 'checklists'].map((c) => store.on(c, () => { if (tab !== 'log') draw(); else drawHead(); }));
    return () => offs.forEach((f) => f());
  },
};
