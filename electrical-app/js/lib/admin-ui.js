// Small building blocks for the admin screens (Settings, Account, Onboarding, Integrations…), on
// top of the ui.js components (docs/ux/flow-guide.md). Styled in css/account.css ("admin screens").
//
//   formGroup(ui, { header, footer, className }, ...nodes)   a form (labelled fields) inside an inset group
//   switchRow(ui, { title, subtitle, checked, onChange, dataset, badge, disabled })   an iOS toggle row
//   checkRow(ui, { title, subtitle, checked, onClick, dataset })   a choice row with a check when picked
//   infoNote(ui, text, { icon, tone })                       a quiet one-paragraph note in a group

/** A form (or any block of fields) inside an inset grouped card, with an optional header and footer. */
export function formGroup(ui, { header, footer, className, label } = {}, ...kids) {
  return ui.listGroup({ header, footer, label, className: ['adm-form-group', className].filter(Boolean).join(' ') },
    ui.h('div', { class: 'adm-form' }, ...kids));
}

/**
 * A row with an iOS switch on the right. The whole row toggles it (44pt+ target); the switch itself
 * stays a real checkbox (role=switch) for keyboards, screen readers and tests.
 */
export function switchRow(ui, { title, subtitle, checked, onChange, dataset, badge, disabled, label, multiline = true }) {
  const { h } = ui;
  const input = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: Boolean(checked), disabled, 'aria-label': label || (typeof title === 'string' ? title : null),
    onChange: (e) => { ui.haptic?.('selection'); onChange?.(e.target.checked, e); } });
  const row = ui.listRow({ title, subtitle, badge, accessory: input, dataset, multiline });
  row.classList.add('adm-switch-row');
  if (!checked) row.classList.add('is-off');
  const inner = row.querySelector('.ios-row');
  inner.addEventListener('click', (e) => { if (e.target === input || disabled) return; input.click(); });
  row.input = input;
  return row;
}

/** A choice row: tap to pick; the picked one shows a check (iOS picker list). */
export function checkRow(ui, { title, subtitle, checked, onClick, dataset, icon, tone, value }) {
  const row = ui.listRow({
    title, subtitle, icon, tone, value, chevron: false, dataset, multiline: true,
    accessory: ui.h('span', { class: ['adm-check', checked ? 'on' : null], 'aria-hidden': 'true' }, checked ? ui.icon('check', 20) : null),
    onClick,
  });
  const btn = row.querySelector('.ios-row');
  btn.setAttribute('aria-pressed', String(Boolean(checked)));
  return row;
}

/** A one-paragraph note (an info icon and text) for inside a group or under a form. */
export function infoNote(ui, text, { icon = 'info', tone } = {}) {
  return ui.h('div', { class: ['adm-note', tone ? `tone-${tone}` : null] }, ui.icon(icon, 16), ui.h('span', null, text));
}
