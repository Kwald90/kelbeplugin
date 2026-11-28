// Toolbox talks: the topic library, scheduling, signed attendance, PDF and print record.
// Flow (docs/ux/flow-guide.md): upcoming and held talks as rows, the topic library as rows that
// schedule a talk (managers), "Schedule a talk" in the action bar; a talk is a pushed screen with its
// state as a status card and "Sign attendance" (or "Add attendee" on a shared iPad) at the bottom.
import { TOPICS, topicById } from '../../lib/safety-topics.js';
import { talkPdf } from '../../lib/safety-pdf.js';
import { signaturePad, signatureOf } from '../../lib/safety-capture.js';
import { me, jobOptions, jobLabel, nameOf, employeeOptions, emptyNoEmployee, focusOf } from './common.js';
import { group, sheetFoot, dayLabel } from '../fielddocs/kit.js';

export function talksList(el, ctx) {
  const { store, ui, auth } = ctx;
  const manager = auth.isManager();
  const t = ui.today();
  const person = me(ctx);
  const all = store.list('toolboxTalks');
  const upcoming = all.filter((x) => x.status !== 'held' && x.status !== 'cancelled').sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const held = all.filter((x) => x.status === 'held').sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const signed = (x) => (x.attendees || []).some((a) => a.employeeId && a.employeeId === person.id);
  const row = (x) => ui.listRow({
    icon: 'book', tone: x.status === 'held' ? 'green' : x.date === t ? 'amber' : 'blue',
    title: x.title || 'Toolbox talk',
    subtitle: [dayLabel(ui, x.date), x.time, jobLabel(store.get('jobs', x.jobId)), `${(x.attendees || []).length} signed`].filter(Boolean).join(' · '),
    badge: signed(x) ? ui.badge('You signed', 'success') : x.date === t && x.status !== 'held' ? ui.badge('Today', 'accent') : ui.statusBadge(x.status || 'scheduled'),
    href: `#/safety/talks/${x.id}`, dataset: { talk: x.id },
  });
  el.append(ui.listGroup({ header: 'Upcoming', className: 'fd-list' }, upcoming.length ? upcoming.map(row)
    : ui.listRow({ icon: 'calendar', tone: 'gray', title: 'Nothing scheduled', subtitle: manager ? 'Pick a topic from the library below.' : null })));
  if (held.length) el.append(ui.listGroup({ header: 'Held', className: 'fd-list' }, held.slice(0, 50).map(row)));
  el.append(ui.listGroup({ header: 'Topic library', className: 'prominent fd-list sf-topics', footer: manager ? 'Tap a topic to schedule it.' : null }, TOPICS.map((tp) => ui.listRow({
    icon: 'book', tone: 'teal', title: tp.title, subtitle: tp.points[0], value: null,
    onClick: manager ? () => scheduleTalk(ctx, tp.id) : null, dataset: { topic: tp.id },
  }))));
  if (manager && !ctx.readOnly) el.append(ui.actionBar({ label: 'Schedule a talk', icon: 'plus', onClick: () => scheduleTalk(ctx), dataset: { primary: 'schedule-talk' } }));
}

export function scheduleTalk(ctx, topicId = '') {
  const { store, ui, nav } = ctx;
  const person = me(ctx);
  ui.formSheet({
    title: 'Schedule a toolbox talk',
    submitLabel: 'Schedule',
    fields: [
      { label: 'Topic', name: 'topicId', type: 'select', rank: 'safetyTopics', value: topicId, options: [{ value: '', label: 'Custom topic' }, ...TOPICS.map((tp) => ({ value: tp.id, label: tp.title }))], span: true },
      { label: 'Custom title', name: 'title', placeholder: 'Only for a custom topic', span: true },
      { label: 'Job', name: 'jobId', type: 'select', rank: 'jobs', value: ctx.query?.jobId || focusOf(ctx), options: jobOptions(ctx) },
      { label: 'Leader', name: 'leaderId', type: 'select', value: person.id || '', options: employeeOptions(ctx) },
      { label: 'Date', name: 'date', type: 'date', value: ui.today(), required: true },
      { label: 'Time', name: 'time', type: 'time', value: '07:00' },
      { label: 'Location', name: 'location', placeholder: 'e.g. Site trailer', span: true },
    ],
    onSubmit(v) {
      const tp = topicById(v.topicId);
      if (!tp && !v.title.trim()) { ui.toast('Pick a topic or write a title', 'error'); return false; }
      const rec = store.add('toolboxTalks', {
        topicId: tp?.id || null, title: tp ? tp.title : v.title.trim(), points: tp ? [...tp.points] : [], questions: tp ? [...tp.questions] : [],
        jobId: v.jobId || null, leaderId: v.leaderId || null, date: v.date, time: v.time, location: v.location, status: 'scheduled', attendees: [], notes: '', heldAt: null,
      });
      ui.toast('Talk scheduled', 'success');
      setTimeout(() => nav(`safety/talks/${rec.id}`), 0);
    },
  });
}

/** #/safety/talks/<id> */
export function talkView(root, ctx, id) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const manager = auth.isManager();
  const person = me(ctx);
  const host = h('div');
  root.append(host);
  const back = { href: '#/safety?tab=talks', label: 'Talks' };
  const draw = () => {
    ui.clear(host);
    const talk = store.get('toolboxTalks', id);
    if (!talk) { host.append(ui.page({ title: 'Toolbox talk', back, className: 'is-reading fd-pushed' }, ui.empty({ icon: 'book', title: 'Not found', action: ui.button('Safety', { href: '#/safety?tab=talks' }) }))); return; }
    const job = talk.jobId && store.get('jobs', talk.jobId);
    const iSigned = (talk.attendees || []).some((a) => a.employeeId && a.employeeId === person.id);
    const company = store.settings().company || {};
    const n = (talk.attendees || []).length;
    const pdf = () => {
      const bytes = talkPdf(talk, { company, jobLabel: jobLabel(job), leaderName: nameOf(store, talk.leaderId, ''), nameOf: (eid) => nameOf(store, eid, '') });
      ui.download(`toolbox-talk-${talk.date || 'record'}.pdf`, new Blob([bytes], { type: 'application/pdf' }), 'application/pdf');
      store.log('export', `Toolbox talk PDF: ${talk.title}`, 'toolboxTalks', talk.id);
    };
    const notes = h('textarea', { class: 'input', rows: 3, 'aria-label': 'Notes and crew concerns', disabled: !manager }, talk.notes || '');
    const held = talk.status === 'held';
    // The one big action: sign it myself, or (a manager on a shared iPad) add the next attendee.
    const primary = person.id && !iSigned ? { label: 'Sign attendance', icon: 'pen', onClick: () => signSheet(ctx, talk, { self: true }), dataset: { primary: 'sign-talk' } }
      : manager ? { label: 'Add an attendee', icon: 'plus', onClick: () => signSheet(ctx, talk, { self: false }), dataset: { primary: 'add-attendee' } } : null;
    host.append(ui.page({
      title: talk.title || 'Toolbox talk',
      subtitle: [ui.fmtDate(talk.date), talk.time, jobLabel(job), talk.location, talk.leaderId ? `led by ${nameOf(store, talk.leaderId)}` : null].filter(Boolean).join(' · '),
      back, className: 'is-reading fd-pushed sf-talk',
      trailing: [ui.navButton({ icon: 'download', label: 'Download PDF', onClick: pdf }), ui.navButton({ icon: 'printer', label: 'Print', onClick: () => print() })],
    },
    ui.statusCard({
      tone: held ? 'success' : talk.date === ui.today() ? 'accent' : 'info', icon: 'book', eyebrow: held ? 'Held' : talk.date === ui.today() ? 'Today' : 'Scheduled',
      title: `${n} signed${iSigned ? ' · you signed' : ''}`, meta: held && talk.heldAt ? `Held ${ui.fmtDateTime(talk.heldAt)}` : 'Read the key points, ask the questions, then everyone signs.',
      action: manager && !held ? ui.button('Mark held', { icon: 'check', onClick: () => { store.update('toolboxTalks', id, { status: 'held', heldAt: new Date().toISOString() }); ui.toast('Talk marked held', 'success'); } }) : null,
      secondary: manager && held ? ui.button('Reopen', { variant: 'ghost', onClick: () => store.update('toolboxTalks', id, { status: 'scheduled', heldAt: null }) }) : null,
      dataset: { talkStatus: talk.status || 'scheduled' },
    }),
    (talk.points || []).length ? group(ui, { header: 'Key points' }, h('ol', { class: 'sf-points' }, talk.points.map((p) => h('li', null, p)))) : null,
    (talk.questions || []).length ? group(ui, { header: 'Ask the crew' }, h('ul', { class: 'sf-points' }, talk.questions.map((q) => h('li', null, q)))) : null,
    group(ui, { header: 'Notes and crew concerns' }, notes, manager ? h('div', { class: 'fd-actions no-print' }, ui.button('Save notes', { onClick: () => { store.update('toolboxTalks', id, { notes: notes.value }); ui.toast('Saved', 'success'); } })) : null),
    group(ui, { header: `Attendance · ${n}`, className: 'prominent sf-attendance' },
      !person.id && !manager ? emptyNoEmployee(ui) : null,
      n ? h('div', { class: 'sf-attendees' }, talk.attendees.map((a) => h('div', { class: 'sf-attendee' },
        h('div', null, h('strong', null, a.name || nameOf(store, a.employeeId)), a.company ? h('div', { class: 'muted sf-small' }, a.company) : null, h('div', { class: 'muted sf-small' }, ui.fmtDateTime(a.at))),
        a.signature?.dataUrl ? h('img', { class: 'sf-sig-img', src: a.signature.dataUrl, alt: `Signature of ${a.name || ''}` }) : h('span', { class: 'muted' }, 'no signature'))))
        : h('p', { class: 'fd-hint' }, 'Nobody has signed yet.'),
      iSigned ? h('div', { class: 'fd-meta' }, ui.badge('You signed', 'success')) : null),
    manager && !ctx.readOnly ? ui.listGroup({ className: 'no-print' }, ui.listRow({ icon: 'plus', tone: 'blue', title: 'Add attendee', chevron: false, onClick: () => signSheet(ctx, talk, { self: false }), dataset: { addAttendee: '1' } })) : null,
    primary && !ctx.readOnly ? ui.actionBar(primary) : null));
  };
  draw();
  return store.on('toolboxTalks', (e) => { if (e.record?.id === id) draw(); });
}

/** Sign for yourself, or (managers, on a shared iPad) for a crew member or visitor. */
function signSheet(ctx, talk, { self }) {
  const { store, ui } = ctx;
  const { h } = ui;
  const person = me(ctx);
  const who = self ? null : h('select', { class: 'input', 'aria-label': 'Who is signing' }, employeeOptions(ctx, 'Visitor or subcontractor').map((o) => h('option', { value: o.value }, o.label)));
  const visitor = self ? null : h('input', { class: 'input', placeholder: 'Name (visitor or subcontractor)', 'aria-label': 'Visitor name' });
  const company = self ? null : h('input', { class: 'input', placeholder: 'Company (optional)', 'aria-label': 'Company' });
  const pad = signaturePad({ label: self ? `Signature: ${person.name}` : 'Signature' });
  const s = ui.openSheet({
    title: self ? `Sign: ${talk.title}` : 'Add attendee', detent: 'large',
    body: h('div', { class: 'stack fd-sheet' },
      self ? group(ui, {}, h('p', { class: 'sf-flat' }, `I attended this talk and understood it. ${person.name}`)) : group(ui, { header: 'Who' }, who, visitor, company),
      group(ui, { header: 'Signature' }, pad.el)),
    actions: sheetFoot(ui, () => s, ui.button('Sign', { variant: 'primary', icon: 'check', onClick: () => {
      const employeeId = self ? person.id : who.value || null;
      const name = self ? person.name : employeeId ? nameOf(store, employeeId) : visitor.value.trim();
      if (!name) { ui.toast('Pick a person or type a name', 'error'); return; }
      const sig = signatureOf(pad, { name, employeeId });
      if (!sig) { ui.toast('Sign in the box first', 'error'); return; }
      const cur = store.get('toolboxTalks', talk.id);
      if (employeeId && (cur.attendees || []).some((a) => a.employeeId === employeeId)) { ui.toast(`${name} already signed`, 'info'); s.close(); return; }
      store.update('toolboxTalks', talk.id, { attendees: [...(cur.attendees || []), { employeeId, name, company: company?.value.trim() || '', signature: sig, at: sig.at }] }, { summary: `${name} signed ${cur.title}` });
      ui.toast(`${name} signed`, 'success');
      s.close();
    } })),
  });
}
