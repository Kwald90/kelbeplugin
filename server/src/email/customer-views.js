// What each email to a customer says, laid out for email/customer-email.js: a ticket copy, a written
// notice of extra work, a statement, an invoice and an estimate. The plain-text version (the message's
// body) is written next to each sender and says the same things.
import { ticketLabel } from '../../../electrical-app/js/lib/tickets.js';
import { formatMoney } from '../../../electrical-app/js/lib/money.js';

const STATEMENT_LINES = 120; // Gmail cuts a message off at about 100 KB
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** 2026-12-10 -> Dec 10, 2026. Anything else comes back as it is. */
export function niceDay(d) {
  return /^\d{4}-\d{2}-\d{2}$/.test(d || '') && Number.isFinite(Date.parse(`${d}T12:00:00Z`))
    ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { timeZone: 'UTC', dateStyle: 'medium' }) : String(d || '');
}

export const questionsLine = (company) => (company?.phone ? `Questions? Reply to this email or call ${company.phone}.` : 'Questions? Reply to this email.');
const jobName = (job) => [job?.number, job?.title].filter(Boolean).join(' ');

/** The work, and what went into it. Never prices. */
function ticketSections(t, agreement) {
  const qty = (n, unit) => `${n ?? ''} ${unit || ''}`.trim();
  const rows = [
    ...(t.labour || []).map((l) => [l.name || 'Crew', l.travel ? 'Travel' : 'Labour', `${round2(l.hours)} h`]),
    ...(t.materials || []).map((m) => [m.description || '', 'Material', qty(m.qty, m.unit)]),
    ...(t.equipment || []).map((q) => [q.description || '', 'Equipment', qty(q.qty, q.unit)]),
  ];
  return [
    { title: 'Work', lead: t.title || '', text: t.description || '' },
    ...(rows.length ? [{ title: 'Labour and materials', columns: [{ label: 'Item' }, { label: 'Type' }, { label: 'Amount', right: true }], rows }] : []),
    ...(t.agreementText ? [{ title: agreement, text: t.agreementText, quiet: true }] : []),
  ];
}
const ticketFacts = (t, job) => [['Ticket', ticketLabel(t)], ['Job', jobName(job)], ['Date of work', niceDay(t.date)], ['Asked for by', t.requestedBy || ''],
  ['Photos', (t.photos || []).length ? `${t.photos.length}, kept with the ticket` : '']].filter(([, v]) => v);

export function ticketCopyView(t, sig, { job, company, signedAt }) {
  const first = String(sig?.signerName || '').split(/\s+/)[0] || 'there';
  return {
    label: 'Signed ticket', title: 'Your copy of the ticket you signed', preview: `${t.title || ticketLabel(t)}, ${niceDay(t.date)}`,
    intro: [`Hi ${first},`, `This is for work on ${niceDay(t.date)}${job?.title ? ` at ${job.title}` : ''}. Please keep it for your records.`],
    panel: { label: 'Signed by', value: sig?.signerName || 'You', note: signedAt },
    facts: ticketFacts(t, job), sections: ticketSections(t, 'What was agreed'), closing: questionsLine(company),
  };
}

export function ticketNoticeView(t, { job, company, kind, refusedAt }) {
  const refused = kind === 'refusal';
  return {
    label: 'Written notice', title: 'Written notice of extra work', preview: `${ticketLabel(t)} on ${jobName(job) || 'your job'}, done ${niceDay(t.date)}`,
    intro: [`This is written notice of extra work done on ${niceDay(t.date)} on ${jobName(job) || 'your job'}.`],
    panel: refused
      ? { label: 'Signature', value: 'Refused', note: `By ${t.refusal?.by || 'the customer'}${refusedAt ? `, ${refusedAt}` : ''}`, alert: true }
      : { label: 'Signature', value: 'Not signed on site' },
    facts: ticketFacts(t, job), sections: ticketSections(t, 'Agreement on the ticket, not signed'), closing: questionsLine(company),
  };
}

const TYPE = { invoice: 'Invoice', payment: 'Payment', 'credit-note': 'Credit note', 'on-account': 'Payment', refund: 'Refund', reversal: 'Payment reversed' };

export function statementView({ client, company, currency, statement: st }) {
  const m = (c) => formatMoney(c, { currency });
  const a = st.aging || {}, late = (a.d30 || 0) + (a.d60 || 0) + (a.d90 || 0) + (a.d90p || 0), owes = st.closingCents >= 0;
  const shown = st.rows.slice(-STATEMENT_LINES), left = st.rows.length - shown.length;
  const start = left ? st.rows[left - 1].balanceCents : st.openingCents;
  const pairs = (title, list) => { const rows = list.filter(([, c]) => c).map(([k, c]) => [k, m(c)]); return rows.length ? [{ title, columns: [{ label: '' }, { label: '', right: true }], rows }] : []; };
  return {
    label: 'Statement', title: `Statement for ${client.name || 'your account'}`, taxNumber: true,
    preview: `${owes ? 'Balance' : 'Credit'} ${m(Math.abs(st.closingCents))} on ${niceDay(st.to)}`,
    intro: [`${niceDay(st.from)} to ${niceDay(st.to)}`],
    panel: { label: owes ? 'Balance' : 'Credit on your account', value: m(Math.abs(st.closingCents)), note: late > 0 ? `${m(late)} is past due` : '', alert: late > 0 },
    sections: [
      { title: 'Activity', columns: [{ label: 'Date' }, { label: 'Details' }, { label: 'Amount', right: true }, { label: 'Balance', right: true }],
        rows: [[left ? '' : niceDay(st.from), left ? `Balance after ${left} earlier line${left === 1 ? '' : 's'}` : 'Opening balance', '', m(start)],
          ...shown.map((r) => [niceDay(r.date), `${TYPE[r.type] || r.type} ${r.number || ''}${r.dueDate ? `, due ${niceDay(r.dueDate)}` : ''}`.trim(), r.chargeCents ? m(r.chargeCents) : m(-r.creditCents), m(r.balanceCents)])] },
      ...pairs('What is unpaid, by age', [['Not due yet', a.current], ['1 to 30 days late', a.d30], ['31 to 60 days late', a.d60], ['61 to 90 days late', a.d90], ['More than 90 days late', a.d90p]]),
      ...pairs('Also on your account', [['Holdback you kept (owed at release)', st.holdbackRetainedCents], ['In dispute', st.disputedCents], ['Payments not applied yet', st.onAccountCents], ['Credit notes not applied yet', st.creditsCents], ['Deposits held', st.depositsUnappliedCents]]),
    ],
    closing: questionsLine(company),
  };
}

/** An invoice or estimate: `amount` { label, cents }, `day` { label, on }, payUrl only when it can be paid online. */
export function documentView({ what, doc, job = null, company, greeting, message, amount, day, payUrl = null, ask = '', currency }) {
  const value = formatMoney(amount.cents, { currency });
  return {
    label: what, title: `${what} ${doc.number || ''}`.trim(), taxNumber: true, preview: `${amount.label} ${value}${day?.on ? `, ${day.label.toLowerCase()} ${niceDay(day.on)}` : ''}`,
    intro: [greeting, message], panel: { label: amount.label, value, note: day?.on ? `${day.label} ${niceDay(day.on)}` : '' },
    ...(payUrl ? { button: { label: 'Pay online', url: payUrl } } : {}),
    facts: [['Project', doc.title || job?.title || ''], ['Issued', niceDay(doc.issueDate)]].filter(([, v]) => v),
    closing: [ask, questionsLine(company)].filter(Boolean).join(' '),
  };
}
