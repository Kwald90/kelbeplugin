// Customer activity: who has been using the app, what they did step by step, what they could have opened and
// never did, and where they got stuck (docs/modules/activity.md). #/activity is everybody; #/activity/<company>/<person>
// is one person, and opening it is written to that company's audit log.
import { get } from '../api.js';
import { ago, duration } from '../fmt.js';
import { banner, loader } from '../kit.js';
import { screenName } from '/js/lib/usage.js';

const PERIODS = [{ id: '1', label: 'Today' }, { id: '7', label: '7 days' }, { id: '30', label: '30 days' }, { id: '90', label: '90 days' }];
const KIND = {
  error: ['Error', 'danger'], crash: ['Fault', 'danger'], blocked: ['Not allowed', 'warning'], rage: ['Tapping', 'warning'],
  nothing: ['No results', 'warning'], signin: ['Sign-in', 'warning'], circles: ['Going in circles', 'warning'], long: ['Long pause', 'info'],
};
const kindBadge = (ui, kind) => ui.badge(...(KIND[kind] || [kind, 'neutral']));
const PERIOD_KEY = 'hq.activity.days';
const savedDays = () => { try { const v = localStorage.getItem(PERIOD_KEY); return PERIODS.some((p) => p.id === v) ? v : '30'; } catch { return '30'; } };
const span = (ms) => duration(Math.round((ms || 0) / 1000));
const phone = () => matchMedia('(max-width: 640px)').matches;
const times = (n) => (n > 1 ? ` (${n} times)` : '');

function periods(ui, days, onPick) {
  return ui.segmented(PERIODS, days, (v) => { try { localStorage.setItem(PERIOD_KEY, v); } catch { /* storage blocked */ } onPick(v); }, { label: 'Period' });
}

export default {
  render(root, ctx) { return ctx.params.length >= 2 ? person(root, ctx) : everybody(root, ctx); },
};

function everybody(root, { ui, nav }) {
  const { h } = ui;
  let days = savedDays(), term = '', data = null;
  const body = h('div', { class: 'stack' });
  root.append(ui.page({ title: 'Customer activity', subtitle: 'Who is using the app, and where they get stuck' },
    h('div', { class: 'hq-toolbar' }, periods(ui, days, (v) => { days = v; load(); }), h('span', { class: 'grow' }), ui.searchBox('Person or company', (v) => { term = v.trim().toLowerCase(); draw(); })), body));

  function load() { return loader(ui, body, async () => { data = await get(`/api/hq/usage?days=${days}`); draw(); }); }

  function draw() {
    if (!data) return;
    ui.clear(body);
    const rows = data.people.filter((p) => !term || p.name.toLowerCase().includes(term) || p.tenantName.toLowerCase().includes(term));
    const empty = ui.empty({ icon: 'users', title: term ? 'Nobody matches' : 'Nobody in this period', text: term ? 'Try another name.' : 'Pick a longer period.' });
    const facts = (p) => [ago(p.lastAt), `${p.visits} ${p.visits === 1 ? 'visit' : 'visits'}`, p.tracked ? span(p.activeMs) : null, `${p.saves} saved`, p.off ? 'turned off' : null].filter(Boolean).join(' · ');
    body.append(...ui.section('People', phone() && rows.length ? h('div', { class: 'list' }, rows.map((p) => h('a', { class: 'list-row', href: `#/activity/${p.tenantId}/${p.userId}` },
      h('div', { class: 'grow' }, h('div', { class: 'title' }, p.name), h('div', { class: 'meta' }, `${p.tenantName} · ${p.role}`), h('div', { class: 'meta' }, facts(p))), p.stuck ? ui.badge(`stuck ${p.stuck}`, 'warning') : null, ui.icon('chevron-right', 16)))) : ui.table({
      columns: [
        { key: 'name', label: 'Person', render: (p) => h('div', null, h('strong', null, p.name), h('div', { class: 'muted hq-small' }, `${p.tenantName} · ${p.role}`)), sort: (p) => p.name.toLowerCase() },
        { key: 'last', label: 'Last seen', render: (p) => ago(p.lastAt), sort: (p) => p.lastAt },
        { key: 'visits', label: 'Visits', align: 'right', render: (p) => (p.off ? h('span', null, ui.badge('turned off'), ` ${p.visits}`) : p.visits), sort: (p) => p.visits },
        { key: 'time', label: 'Time in the app', align: 'right', render: (p) => (p.tracked ? span(p.activeMs) : '—'), sort: (p) => p.activeMs },
        { key: 'screens', label: 'Screens', align: 'right', render: (p) => p.screens || '—', sort: (p) => p.screens },
        { key: 'saves', label: 'Saves', align: 'right', render: (p) => ui.fmtNum(p.saves), sort: (p) => p.saves },
        { key: 'stuck', label: 'Got stuck', align: 'right', render: (p) => (p.stuck ? ui.badge(String(p.stuck), 'warning') : '—'), sort: (p) => p.stuck },
      ],
      rows, onRowClick: (p) => nav(`activity/${p.tenantId}/${p.userId}`),
      empty,
    })));
    body.append(...ui.section('Where people get stuck', !data.stuck.length ? ui.empty({ icon: 'check', compact: true, title: 'Nothing found in this period' }) : phone() ? h('div', { class: 'list' }, data.stuck.map((s) => h('div', { class: 'list-row' },
      h('div', { class: 'grow' }, h('div', { class: 'title' }, `${s.text}${times(s.times)}`), h('div', { class: 'meta' }, `${s.name} · ${s.people} ${s.people === 1 ? 'person' : 'people'}`)), kindBadge(ui, s.kind)))) : ui.table({
      columns: [
        { key: 'kind', label: 'What', render: (s) => kindBadge(ui, s.kind), sort: (s) => s.kind },
        { key: 'name', label: 'Screen', render: (s) => s.name, sort: (s) => s.name },
        { key: 'text', label: 'What happened', render: (s) => s.text },
        { key: 'people', label: 'People', align: 'right', render: (s) => s.people, sort: (s) => s.people },
        { key: 'times', label: 'Times', align: 'right', render: (s) => s.times, sort: (s) => s.times },
      ],
      rows: data.stuck,
    })));
    body.append(h('p', { class: 'muted hq-small' }, 'Screens, buttons and error messages only, never what people type. Kept 90 days. People can turn it off in Account. Saves come from the audit log, so they also cover people and visits from before this was recorded.'));
  }

  load();
  return () => {};
}

function person(root, { ui, params, nav }) {
  const { h } = ui;
  const [tenantId, userId] = params;
  let days = savedDays();
  const host = h('div', { class: 'content hq-person' }), body = h('div', { class: 'stack' });
  const head = h('header', { class: 'page-head' }, h('div', null, h('h1', null, 'Customer activity')));
  host.append(head, h('div', { class: 'hq-toolbar' }, periods(ui, days, (v) => { days = v; load(); })), body);
  root.append(host);

  function load() {
    return loader(ui, body, async () => {
      const d = await get(`/api/hq/usage/${encodeURIComponent(tenantId)}/${encodeURIComponent(userId)}?days=${days}`);
      ui.clear(head);
      head.append(h('div', null, h('h1', null, d.name), h('div', { class: 'sub' }, h('a', { href: `#/tenants/${tenantId}` }, d.tenantName), ` · ${d.role} · last signed in ${d.lastLoginAt ? ago(d.lastLoginAt) : 'never'}`)),
        h('div', { class: 'actions' }, ui.button('Everybody', { icon: 'chevron-left', variant: 'ghost', onClick: () => nav('activity') })));
      draw(d);
    });
  }

  function draw(d) {
    ui.clear(body);
    const tracked = d.visits.filter((v) => v.tracked), stuck = d.visits.flatMap((v) => v.stuck), saves = d.visits.reduce((n, v) => n + v.saves, 0);
    if (d.off) body.append(banner(ui, 'degraded', `${d.name} turned this off`, 'Only what was saved is shown, from the audit log.'));
    else if (!tracked.length && d.visits.length) body.append(banner(ui, 'degraded', 'Only saves are known for these visits', 'They were before screens were recorded, or on an old copy of the app. The next visit shows every screen.'));
    body.append(h('div', { class: 'grid hq-stats' },
      ui.stat({ label: 'Visits', value: d.visits.length, hint: d.visits[0] ? `Latest ${ago(d.visits[0].endedAt)}` : 'None in this period' }),
      ui.stat({ label: 'Time in the app', value: tracked.length ? span(tracked.reduce((n, v) => n + v.activeMs, 0)) : '—', hint: 'With the window in front' }),
      ui.stat({ label: 'Saves', value: ui.fmtNum(saves), hint: 'From the audit log' }),
      ui.stat({ label: 'Got stuck', value: stuck.length, hint: stuck.length ? 'Listed below' : 'No signs of it', tone: stuck.length ? 'accent' : null })));

    if (stuck.length || d.refused.length) body.append(...ui.section('Where they got stuck', h('div', { class: 'list' },
      stuck.sort((a, b) => b.at.localeCompare(a.at)).map((s) => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, `${s.text}${times(s.times)}`), h('div', { class: 'meta' }, `${screenName(s.screen)} · ${ui.fmtDateTime(s.at)}`)), kindBadge(ui, s.kind))),
      d.refused.map((r) => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, r.message || r.code), h('div', { class: 'meta' }, `Not saved on the server: ${r.collection} · ${ui.fmtDateTime(r.at)}`)), ui.badge('Not saved', 'danger'))))));

    body.append(...ui.section('Visits', d.visits.length ? h('div', { class: 'stack' }, d.visits.map((v, i) => visit(v, i === 0)))
      : ui.empty({ icon: 'clock', title: 'No visits in this period', text: 'Pick a longer period.' })));

    if (d.screens.length) body.append(...ui.section('Screens they used', ui.table({
      columns: [
        { key: 'name', label: 'Screen', render: (s) => s.name, sort: (s) => s.name },
        { key: 'times', label: 'Opened', align: 'right', render: (s) => s.times, sort: (s) => s.times },
        { key: 'ms', label: 'Time', align: 'right', render: (s) => span(s.ms), sort: (s) => s.ms },
      ],
      rows: d.screens,
    })));
    if (d.reach.can.length) body.append(...ui.section(`Could open but never did (${d.reach.never.length} of ${d.reach.can.length})`,
      d.reach.never.length ? h('div', { class: 'hq-pill-list' }, d.reach.never.map((s) => ui.badge(s.name))) : h('p', { class: 'muted' }, 'They have been on every screen they can open.')));
  }

  function visit(v, open) {
    const facts = [v.tracked ? `${span(v.activeMs)} in the app` : 'saves only', v.screens.length ? `${v.screens.length} screens` : null, `${v.saves} saved`, v.device ? `${v.device}${v.native ? ', iPhone app' : ''}` : null].filter(Boolean).join(' · ');
    return h('details', { class: 'card hq-visit', open },
      h('summary', null, h('strong', null, ui.fmtDateTime(v.startedAt)), h('span', { class: 'muted hq-small grow' }, facts), v.stuck.length ? ui.badge(`stuck ${v.stuck.length}`, 'warning') : null),
      h('ol', { class: 'hq-steps-list' }, v.steps.map((s) => h('li', { class: `is-${s.type}` },
        h('time', { class: 'num', datetime: s.at }, new Date(s.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })),
        h('span', { class: 'grow' }, s.type === 'press' ? h('span', { class: 'muted' }, `Pressed ${s.text}`) : s.type === 'open' ? h('strong', null, s.text) : s.text),
        s.type === 'open' ? h('span', { class: 'muted num hq-small' }, span(s.ms)) : s.type === 'save' ? ui.badge('Saved', 'success') : s.type === 'stuck' ? kindBadge(ui, s.kind) : null))));
  }

  load();
  return () => {};
}
