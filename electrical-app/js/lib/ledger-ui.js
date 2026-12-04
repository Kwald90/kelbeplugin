// Small pieces shared by the Accounting screens (modules/ledger.js and lib/ledger-ops-ui.js): calls to
// /api/v1/ledger, one-at-a-time buttons, account pickers and printing. No state.
import { ACCOUNT_TYPES, TYPE_LABEL } from './ledger.js';
import { note } from './money-ui.js';

export const API = '/api/v1/ledger';
export const MFA_TEXT = 'Turn on and verify two-step sign-in first (Account)';

/** An account as people read it: '1200 Accounts receivable'. Reports may send the object or a name. */
export function accountLabel(a) {
  if (a == null) return '';
  if (typeof a !== 'object') return String(a);
  return [a.number, a.name].filter(Boolean).join(' ');
}

/** The toast for a failed call. */
export function errorText(e, what = 'That') {
  if (e?.code === 'mfa_required') return MFA_TEXT;
  if (e?.code === 'offline' || e?.status === 0) return `${what} needs a connection. Try again when you are online.`;
  return e?.message || `${what} did not work.`;
}

export const get = (ctx, path) => ctx.app.api.get(`${API}${path}`);
/** A call that changes something: toasts its own failure (and marks the error so it isn't toasted twice). */
export async function send(ctx, method, path, body, what) {
  try { return await ctx.app.api[method](`${API}${path}`, body); } catch (e) {
    ctx.ui.toast(errorText(e, what), 'error', 5000);
    if (e && typeof e === 'object') e.shown = true;
    throw e;
  }
}
/** A click handler that runs once at a time and disables its button meanwhile (no double posting). */
export function once(ui, fn) {
  let running = false;
  return async (e) => {
    if (running) return;
    running = true;
    const btn = e?.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    if (btn) btn.disabled = true;
    try { await fn(e); } catch (err) { if (!err?.shown) ui.toast(err?.message || 'That did not work.', 'error', 5000); } finally {
      running = false;
      if (btn) btn.disabled = false;
    }
  };
}
/** Element.append, minus null/false children and with arrays flattened (append would print "null"). */
export const put = (el, ...kids) => { el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false)); return el; };
export const loadingRow = (ui) => ui.listGroup({}, ui.listRow({ title: 'Loading…', chevron: false }));
export function loadFailed(ui, e, retry) {
  const missing = e?.status === 404;
  return ui.h('div', null,
    note(ui, missing ? 'Accounting is not available on your company’s server yet.' : errorText(e, 'Loading the ledger'), { tone: 'warning' }),
    missing ? null : ui.button('Try again', { icon: 'redo', onClick: retry }));
}
/** A date input for listRow accessories. */
export const dateInput = (ui, name, value, label, onChange) => ui.h('input', { type: 'date', class: 'mx-inline', name, value: value || '', 'aria-label': label, onChange: onChange ? (e) => onChange(e.target.value) : null });
export const notOnYet = (ctx) => ctx.ui.empty({ icon: 'book', title: 'The ledger is off', text: 'Turn it on from Overview first.', action: ctx.ui.button('Overview', { variant: 'primary', href: '#/ledger' }), compact: true });

/** <optgroup>s of accounts by type, for a <select>. `types` limits which types show. */
export function accountOptions(h, accounts, selected, types = ACCOUNT_TYPES) {
  return types.map((t) => {
    const list = accounts.filter((a) => a.type === t);
    return list.length ? h('optgroup', { label: TYPE_LABEL[t] }, list.map((a) => h('option', { value: a.id, selected: a.id === selected }, `${accountLabel(a)}${a.active === false ? ' (inactive)' : ''}`))) : null;
  });
}
/** The account people mean by "the bank": the one keyed 'bank', else the first asset. */
export const defaultBank = (accounts) => (accounts || []).find((a) => a.key === 'bank') || (accounts || []).find((a) => a.type === 'asset') || null;

/** Print a node alone (doc-view's printNode, loaded only to print: it is heavy). */
export function printAlone(ui, node) {
  import('./doc-view.js').then(({ printNode }) => printNode(node)).catch(() => ui.toast('Printing is not available here.', 'error'));
}
