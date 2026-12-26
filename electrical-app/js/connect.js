// The page an outside app (Claude, ChatGPT, another MCP client) sends someone to, to connect it to
// Fishtape: GET /api/oauth/authorize serves the shell (server/src/connectors/pages.js), this draws it.
// Sign-in, two-step sign-in and the lockout are the app's own (modules/account.js renderGate). Then the
// person sees who is asking, as whom and for what, and allows it or not. docs/ai/connectors.md.
import * as ui from './ui.js';
import { api, session, isUnreachable } from './session.js';
import { renderGate } from './modules/account.js';
import { BRAND } from './brand.js';
import { accessChoices, reachOf, returnAddress, roleLabel, trustOf } from './lib/connectors.js';

const { h } = ui;
const RETURN_KEY = 'ft.connect.return';
const root = document.getElementById('connect');
const read = (name) => document.querySelector(`meta[name="${name}"]`)?.content || null;

try { const t = localStorage.getItem('kc.theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* storage blocked */ }

const keep = {
  get() { try { return sessionStorage.getItem(RETURN_KEY); } catch { return null; } },
  set(v) { try { if (v == null) sessionStorage.removeItem(RETURN_KEY); else sessionStorage.setItem(RETURN_KEY, v); } catch { /* storage blocked */ } },
};

function show(...kids) {
  ui.clear(root);
  root.className = 'gate';
  root.removeAttribute('aria-busy');
  root.append(h('main', { class: 'gate-card card connect-card' }, ...kids));
}

const brand = () => h('div', { class: 'gate-brand' }, h('span', { class: 'gate-logo' }, ui.icon('zap', 22)), h('strong', null, BRAND.name));
const note = (text, tone, icon = tone === 'warning' ? 'alert' : 'info') => h('div', { class: ['gate-note', 'connect-note', tone], role: tone === 'danger' ? 'alert' : null }, ui.icon(icon, 18), h('span', null, text));

function problem(title, text, ...actions) {
  show(brand(), h('h1', null, title), h('p', { class: 'muted gate-sub' }, text), ...actions);
}

/** Two tiles: us and the app. Letters, not logos: a logo would vouch for a name we may not have checked. */
const pair = (name) => h('div', { class: 'connect-pair', 'aria-hidden': 'true' },
  h('span', { class: 'gate-logo' }, ui.icon('zap', 24)), h('span', { class: 'connect-link' }, ui.icon('link', 18)), h('span', { class: 'connect-tile' }, (name || '?').replace(/^www\./, '')[0].toUpperCase()));

function consent(data, info) {
  const trust = trustOf(data.app);
  const state = { company: info.companies.find((c) => c.id === info.current) || info.companies[0], access: 'read' };
  const msg = h('div', { class: 'gate-msg', 'aria-live': 'polite' });
  const choices = h('div', { class: 'connect-choices', role: 'radiogroup', 'aria-label': 'What it may do' });
  const reach = h('ul', { class: 'connect-reach' });
  const reachTitle = h('span');

  const draw = () => {
    const offered = accessChoices(data.scopes, state.company);
    if (!offered.some((c) => c.id === state.access)) state.access = 'read';
    ui.clear(choices).append(...offered.map((c) => h('label', { class: ['connect-choice', c.id === state.access ? 'on' : null] },
      h('input', { type: 'radio', name: 'access', value: c.id, checked: c.id === state.access, onChange: () => { state.access = c.id; draw(); choices.querySelector('input:checked')?.focus(); } }),
      h('span', null, h('strong', null, c.title), h('span', { class: 'muted' }, c.text)))));
    reachTitle.textContent = `What it can reach as ${roleLabel(state.company.role).toLowerCase()} at ${state.company.name}`;
    ui.clear(reach).append(...reachOf(state.company, state.access).map((a) => h('li', null, ui.icon('check', 16), h('span', null, a.label), a.write ? ui.badge('can change', 'accent') : null)));
  };

  const connect = ui.button(`Connect ${trust.title}`, { variant: 'primary lg', onClick: async () => {
    if (connect.disabled) return;
    connect.disabled = true;
    ui.clear(msg);
    try {
      const { redirect } = await api.post('/api/v1/connectors/allow', { request: data.request, tenantId: state.company.id, access: state.access });
      leave(redirect, trust);
    } catch (e) {
      connect.disabled = false;
      if (e.status === 401 || e.code === 'mfa_required' || e.code === 'mfa_enrolment_required') return start(data);
      if (e.code === 'request_expired') return expired();
      msg.append(note(isUnreachable(e) ? "Can't reach the server. Check the connection and try again." : e.message, 'danger', 'alert'));
    }
  } });
  connect.classList.add('wide');
  const cancel = h('a', { class: 'btn secondary lg wide', href: data.cancel, rel: 'noreferrer' }, 'Cancel');

  const company = info.companies.length > 1
    ? h('label', { class: 'field' }, h('span', null, 'Company'), h('select', { class: 'input', onChange: (e) => { state.company = info.companies.find((c) => c.id === e.target.value); draw(); } },
      info.companies.map((c) => h('option', { value: c.id, selected: c === state.company }, c.name))))
    : null;

  show(
    pair(trust.title),
    h('h1', null, 'Connect ', h('span', { class: 'connect-name' }, trust.title), ` to ${BRAND.name}?`),
    h('p', { class: 'muted gate-sub' }, 'You will be sent back to ', h('strong', { class: 'connect-host' }, trust.host), '.'),
    trust.warning ? note(trust.warning, 'warning') : null,
    h('div', { class: 'connect-who' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, ui.initials(info.person.name || info.person.email)),
      h('div', { class: 'grow' }, h('strong', null, info.person.name || info.person.email), h('span', { class: 'muted' }, info.companies.length > 1 ? info.person.email : `${info.person.email} · ${state.company.name}`)),
      h('button', { type: 'button', class: 'btn ghost sm', onClick: async () => { await session.logout(); start(data); } }, 'Not you?')),
    company,
    h('h2', { class: 'connect-label' }, 'What it may do'), choices,
    h('details', { class: 'connect-details' }, h('summary', null, reachTitle), reach),
    h('p', { class: 'connect-limits' }, ui.icon('shield-check', 18), h('span', null, 'It can never delete records, take or record payments, change settings or send anything. New estimates and invoices are drafts until a person sends them.')),
    msg,
    h('div', { class: 'connect-actions' }, connect, cancel),
    h('p', { class: 'muted connect-foot' }, 'Disconnect it any time in Fishtape: Account, then Connected apps.'));
  draw();
  root.querySelector('h1').tabIndex = -1;
  root.querySelector('h1').focus({ preventScroll: true });
}

/** Hand over to the app. An app on this computer may leave the page open, so say what happened. */
function leave(redirect, trust) {
  problem('Connected', trust.host === 'this computer' ? 'Go back to the app you started from. You can close this page.' : `Taking you back to ${trust.host}…`);
  location.assign(redirect);
}

const expired = () => problem('This request is too old', 'Close this page and start again from the app you want to connect.');

function gate(data, view, opts = {}) {
  root.removeAttribute('aria-busy');
  renderGate(root, view, {
    opts, restart: () => start(data), startDemo: () => {},
    // Tells the sign-in screens what this is for (no demo, no crew PIN) and to come back here after Google or Microsoft.
    connect: { title: trustOf(data.app).title, beforeLeave: () => keep.set(JSON.stringify({ url: location.href, at: Date.now() })) },
  });
}

async function start(data, error = null) {
  const res = await session.load();
  if (res.state === 'offline') {
    return problem("Can't reach the server", 'Check the connection and try again.', ui.button('Try again', { variant: 'primary lg', onClick: () => start(data, error) }));
  }
  if (res.state === 'signed-out') return gate(data, 'sign-in', { error });
  if (res.me.session?.mfa) return gate(data, 'mfa', { mfa: res.me.session.mfa });
  if (res.me.session?.kind === 'crew') {
    return problem('Sign in with your own account', 'This device is signed in with a crew PIN. Connecting an app needs your email and password.',
      ui.button('Sign in', { variant: 'primary lg', onClick: async () => { await session.logout(); start(data); } }));
  }
  try {
    const info = await api.post('/api/v1/connectors/request', { request: data.request });
    if (!info.companies.length) return gate(data, 'no-company', { me: res.me });
    consent(data, info);
  } catch (e) {
    if (e.code === 'request_expired') return expired();
    problem('That did not work', e.message, ui.button('Try again', { variant: 'primary lg', onClick: () => start(data) }));
  }
}

const saved = keep.get();
if (read('ft-connect-resume')) {
  // Back from Google or Microsoft: on to the page they left, which knows the app and the request.
  const back = returnAddress(saved, location.origin);
  const code = new URLSearchParams(location.search).get('error');
  if (!back) { keep.set(null); expired(); } else {
    keep.set(code ? JSON.stringify({ error: code.slice(0, 40) }) : null);
    location.replace(back);
  }
} else {
  let error = null;
  try { error = JSON.parse(saved)?.error || null; } catch { /* nothing kept */ }
  keep.set(null);
  start(JSON.parse(read('ft-connect')), error);
}
