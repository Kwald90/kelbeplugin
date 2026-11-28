// Get paid — the close-the-sale flow (docs/releases/r1-get-paid.md): one guided sequence per job,
// quote -> customer approval -> invoice -> payment, so a field tech closes and collects at the house
// without hopping between five screens. It owns NONE of the estimate, invoice or Stripe logic: it
// reuses the real functions — the estimate sign + accept (acceptSideEffects + esign), the existing
// invoice-from-estimate builder (#/invoices/new?estimateId=), and the Stripe pay-link tools — and
// only adds the connective tissue and the "what's next" checklist on top.
import { docTotals, moneyFormatter } from '../lib/money.js';
import { buildSignature, signatureSheet, queueSignatureFirst } from '../lib/esign.js';
import { moduleOn } from '../lib/modules.js';
import { invoiceOnlineTools } from './integrations.js';
import { acceptSideEffects } from './estimates.js';
import {
  pickEstimate, invoiceForEstimate, owing, steps, flowComplete, currentStep, progress,
} from '../lib/getpaid.js';
import { matches } from '../lib/money-ui.js';

const jobLabel = (j) => (j ? `${j.number ? `${j.number} · ` : ''}${j.title || 'Job'}` : 'Job');

function loadCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href$="css/getpaid.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'css/getpaid.css';
  document.head.append(link);
}

export default {
  id: 'getpaid',
  title: 'Get paid',
  icon: 'dollar-sign',
  group: 'money',
  perm: 'invoices',
  render(root, ctx) {
    loadCss();
    const [jobId] = ctx.params;
    if (jobId) return renderFlow(root, ctx, jobId);
    return renderList(root, ctx);
  },
};

// ---------- the chooser: jobs with a quote, closest-to-paid last ----------
function renderList(root, ctx) {
  const { store, ui } = ctx;
  const { h } = ui;
  const host = h('div', { class: 'mx-list' });
  let q = '';

  const meter = (st) => h('span', { class: 'gp-meter', 'aria-hidden': 'true' }, st.map((s) => h('i', { class: s.done ? 'on' : null })));
  function draw() {
    ui.clear(host);
    const ests = store.list('estimates');
    const invoices = store.list('invoices');
    const payments = store.list('payments');
    const money = moneyFormatter(store.settings());
    const needle = q.trim().toLowerCase();
    const rows = store.list('jobs')
      .map((job) => {
        const estimate = pickEstimate(ests, job.id);
        if (!estimate) return null; // the flow starts from a quote
        const invoice = invoiceForEstimate(invoices, estimate.id);
        const bal = owing(invoice, payments);
        const st = steps({ estimate, invoice, bal });
        return { job, estimate, invoice, bal, st, prog: progress(st), done: flowComplete(st), next: currentStep(st) };
      })
      .filter(Boolean)
      .filter((r) => matches(needle, r.job.number, r.job.title, r.estimate.number, clientOf(store, r.job)))
      .sort((a, b) => Number(a.done) - Number(b.done) || b.prog.done - a.prog.done
        || String(b.job.number || '').localeCompare(String(a.job.number || '')));
    if (!rows.length) {
      host.append(ui.empty({
        icon: 'dollar-sign',
        title: needle ? 'No jobs match' : 'Nothing to close yet',
        text: needle ? 'Try a job number, a customer or a title.' : 'Get paid walks a job from quote to signature to invoice to payment in one place. Start by creating an estimate on a job; it will show up here, ready to close.',
        action: needle ? null : ui.button('All estimates', { href: '#/estimates' }),
      }));
      return;
    }
    const row = (r) => ui.listRow({
      leading: meter(r.st),
      title: r.job.title || r.job.number || 'Job',
      subtitle: [r.job.number, clientOf(store, r.job), r.done ? 'paid' : r.next ? `next: ${r.next.label.toLowerCase()}` : null].filter(Boolean).join(' · '),
      value: typeof r.bal === 'number' && r.bal > 0 ? `${money(r.bal, { whole: true })} owing` : r.done ? null : money(docTotals(r.estimate).totalCents, { whole: true }),
      badge: r.done ? ui.badge('Paid', 'success') : null,
      href: `#/getpaid/${r.job.id}`, dataset: { getpaid: r.job.id },
    });
    const open = rows.filter((r) => !r.done), paid = rows.filter((r) => r.done);
    if (open.length) host.append(ui.listGroup({ header: `To close · ${open.length}`, footer: 'Each dot is a step: quote, approval, invoice, payment.' }, open.map(row)));
    if (paid.length) host.append(ui.listGroup({ header: `Paid · ${paid.length}` }, paid.map(row)));
  }

  root.append(ui.page({
    title: 'Get paid', subtitle: 'Quote → approval → invoice → payment', className: 'is-reading mx-page gp-page',
    search: ui.searchField({ placeholder: 'Job, customer or quote', label: 'Search jobs to close', onInput: (v) => { q = v; draw(); } }),
  }, host));
  draw();
  const off = ['estimates', 'invoices', 'payments', 'jobs'].map((c) => store.on(c, () => { if (!document.querySelector('.sheet, .dialog')) draw(); }));
  return () => off.forEach((fn) => fn && fn());
}

const clientOf = (store, job) => (job?.clientId ? store.get('clients', job.clientId)?.name || '' : '');

// ---------- the flow for one job ----------
function renderFlow(root, ctx, jobId) {
  const { store, ui, nav } = ctx;
  const { h } = ui;
  const job = store.get('jobs', jobId);
  if (!job) { ui.toast('That job is gone.', 'error'); nav('#/getpaid'); return; }
  const host = h('div', { class: 'gp-flow' });
  let bar = h('span', { class: 'mx-bar-slot', hidden: true });

  function model() {
    const estimate = pickEstimate(store.list('estimates'), jobId);
    const invoice = invoiceForEstimate(store.list('invoices'), estimate?.id);
    const bal = owing(invoice, store.list('payments'));
    return { estimate, invoice, bal, st: steps({ estimate, invoice, bal }) };
  }

  function draw() {
    ui.clear(host);
    const money = moneyFormatter(store.settings());
    const { estimate, invoice, bal, st } = model();
    const byKey = Object.fromEntries(st.map((s) => [s.key, s]));
    const now = currentStep(st);
    const complete = flowComplete(st);
    const n = now ? st.indexOf(now) + 1 : st.length;

    // The state on top.
    const card = complete
      ? ui.statusCard({ tone: 'success', icon: 'check', eyebrow: 'All four steps done', title: 'Paid in full', meta: `${invoice.number || 'The invoice'} is settled. Nice work.`, dataset: { gpPaid: '1' } })
      : ui.statusCard({
        tone: now?.key === 'pay' ? 'accent' : 'info', icon: { quote: 'file-text', sign: 'pen', invoice: 'receipt', pay: 'dollar' }[now?.key] || 'zap',
        eyebrow: `Step ${n} of ${st.length}`,
        title: { quote: 'Start a quote', sign: 'Get the customer’s approval', invoice: 'Send the invoice', pay: typeof bal === 'number' ? `${money(bal)} owing` : 'Get paid' }[now?.key] || 'Next step',
        meta: { quote: 'Price the work from the price book or a takeoff.', sign: estimate ? `${estimate.number || 'The estimate'} · ${money(docTotals(estimate).totalCents)} with tax` : '', invoice: 'Bill the accepted quote; its lines come across.', pay: 'Take a card on the spot, or record cash or a cheque.' }[now?.key] || '',
      });

    // The four steps as rows: a numbered tile, what was done, where it lives.
    const tile = (s, i) => h('span', { class: ['ios-tile', `is-${s.state === 'todo' ? 'blocked' : s.state}`], 'aria-hidden': 'true' }, s.done ? ui.icon('check', 18) : h('span', { class: 'gp-num' }, String(i + 1)));
    const stateWord = (s) => (s.done ? 'done' : s.state === 'now' ? 'now' : 'after the step above');
    const stepRows = [
      ui.listRow({ leading: tile(byKey.quote, 0), title: 'Quote', subtitle: estimate ? `${estimate.number || 'Estimate'} · ${money(docTotals(estimate).totalCents)}` : stateWord(byKey.quote), href: estimate ? `#/estimates/${estimate.id}` : null, label: `Quote, ${stateWord(byKey.quote)}` }),
      ui.listRow({ leading: tile(byKey.sign, 1), title: 'Customer approval', label: `Customer approval, ${stateWord(byKey.sign)}`,
        subtitle: estimate && estimate.status === 'accepted' ? `Accepted${estimate.signedName ? ` by ${estimate.signedName}` : ''}${estimate.signedAt ? ` · ${ui.fmtDate(estimate.signedAt)}` : ''}${estimate.acceptedVia === 'manual' ? ' (recorded)' : ''}` : stateWord(byKey.sign) }),
      ui.listRow({ leading: tile(byKey.invoice, 2), title: 'Invoice', label: `Invoice, ${stateWord(byKey.invoice)}`,
        subtitle: invoice ? `${invoice.number || 'Invoice'} · ${money(docTotals(invoice).totalCents)}${typeof bal === 'number' && bal > 0 ? ` · ${money(bal)} owing` : ''}` : stateWord(byKey.invoice), href: invoice ? `#/invoices/${invoice.id}` : null }),
      ui.listRow({ leading: tile(byKey.pay, 3), title: 'Get paid', label: `Get paid, ${stateWord(byKey.pay)}`,
        subtitle: invoice && typeof bal === 'number' && bal <= 0 ? 'Paid in full' : stateWord(byKey.pay) }),
    ];

    // The one big action is the current step's; the other ways to do it sit under the steps.
    let primary = null;
    const extra = [];
    if (now?.key === 'quote') primary = { label: 'Start a quote', icon: 'file-text', onClick: () => nav(`#/estimates/new?jobId=${job.id}`) };
    else if (now?.key === 'sign' && estimate) {
      primary = { label: 'Get signature', icon: 'pen', onClick: () => getSignature(ctx, estimate, draw) };
      extra.push(ui.listRow({ icon: 'check', tone: 'green', title: 'Approved in person / by phone', subtitle: 'Record it without a signature', onClick: () => manualAccept(ctx, estimate, draw) }));
    } else if (now?.key === 'invoice' && estimate) primary = { label: 'Create the invoice', icon: 'receipt', onClick: () => nav(`#/invoices/new?estimateId=${estimate.id}`) };
    else if (now?.key === 'pay' && invoice) {
      primary = { label: 'Record cash / cheque', icon: 'dollar-sign', onClick: () => nav(`#/invoices/${invoice.id}`) };
      extra.push(ui.listRow({ icon: 'undo', tone: 'gray', title: 'Check for a payment', subtitle: 'Card payments arrive on their own', onClick: draw }));
    }
    const next = primary ? ui.actionBar({ ...primary, dataset: { primary: now.key } }) : h('span', { class: 'mx-bar-slot', hidden: true });
    bar.replaceWith(next);
    bar = next;

    const tools = now?.key === 'pay' && invoice ? invoiceOnlineTools(ctx, invoice, bal) : null;
    host.append(card,
      tools ? h('div', { class: 'inv-pay-tools' }, tools) : '',
      ui.listGroup({ header: 'Steps', className: 'gp-steps' }, stepRows),
      extra.length ? ui.listGroup({ header: 'Or' }, extra) : '',
      now?.key === 'pay' && !moduleOn(store.settings(), 'integrations') ? h('p', { class: 'ios-group-footer mx-hint gp-hint' }, 'Turn on Payments in Settings → Integrations to take a card on the spot; otherwise record the payment by hand.') : '',
      ui.listGroup({ header: 'Related' },
        complete && invoice ? ui.listRow({ icon: 'receipt', tone: 'green', title: 'Open the invoice', href: `#/invoices/${invoice.id}` }) : null,
        ui.listRow({ icon: 'briefcase', tone: 'orange', title: 'Open the job', value: job.number || '', href: `#/jobs/${job.id}` })));
  }

  root.append(ui.page({
    title: job.title || job.number || 'Job', subtitle: ['Get paid', job.number, clientOf(store, job)].filter(Boolean).join(' · '),
    back: { href: '#/getpaid', label: 'Get paid' }, className: 'is-reading mx-page gp-page',
  }, host, bar));
  draw();
  const off = ['estimates', 'invoices', 'payments', 'signatures'].map((c) => store.on(c, () => { if (!document.querySelector('.sheet, .dialog')) draw(); }));
  return () => off.forEach((fn) => fn && fn());
}

// Capture a signature on this estimate and accept it — the same path as the Estimates screen's
// "Sign on this device", so the signature-first sync, budget side-effects and status all match.
function getSignature(ctx, est, redraw) {
  const { store, ui, auth } = ctx;
  const { h } = ui;
  const money = moneyFormatter(store.settings());
  const t = docTotals(est);
  const job = est.jobId ? store.get('jobs', est.jobId) : null;
  signatureSheet(ui, {
    title: `Sign ${est.number || 'estimate'}`, job, captureLocation: store.settings().tickets?.captureLocation !== false, askEmail: true,
    summary: h('div', { class: 'stack' },
      h('div', { class: 'title' }, `${est.number || ''} · ${est.title || ''}`.trim()),
      h('ul', { class: 'gp-lines' }, (est.lines || []).map((l) => h('li', null, `${l.qty ?? ''} ${l.description || ''}`.trim()))),
      h('div', { class: 'gp-total' }, `Total with tax: ${money(t.totalCents)}`),
      est.validUntil ? h('div', { class: 'muted' }, `Valid until ${ui.fmtDate(est.validUntil)}`) : null),
    agreementText: 'I accept this estimate and the work it describes at the total shown.',
    onSigned: async (s) => {
      const sig = await buildSignature({
        docType: 'estimate', doc: est, jobId: est.jobId || null, clientId: est.clientId || null, ...s,
        capturedBy: { employeeId: auth.current().id || null, name: auth.who().name }, device: navigator.userAgent.slice(0, 120),
      });
      store.add('signatures', sig);
      store.update('estimates', est.id, { status: 'accepted', signatureId: sig.id, signedAt: sig.signedAt, signedName: sig.signerName, acceptedVia: 'signature' }, { summary: `${est.number || 'Estimate'} signed` });
      queueSignatureFirst(store, sig.id, [{ coll: 'estimates', id: est.id }]);
      acceptSideEffects(store, store.get('estimates', est.id), ui);
      ui.toast(`${est.number || 'Estimate'} signed by ${sig.signerName}`, 'success');
      redraw();
    },
  });
}

// Record approval given in person or by phone (no on-device signature) — mirrors Estimates' accept.
function manualAccept(ctx, est, redraw) {
  const { store, ui } = ctx;
  const { h } = ui;
  const s = ui.openSheet({
    title: 'Record customer approval', dialog: true,
    body: h('p', null, `Record approval for ${est.number || 'this estimate'} only after you have it from the customer in person or by phone. This updates the estimate; it does not capture a signature.`),
    actions: [
      ui.button('Cancel', { variant: 'ghost', onClick: () => s.close() }),
      ui.button('Record approval', {
        variant: 'primary', icon: 'check', onClick: () => {
          store.update('estimates', est.id, { status: 'accepted', acceptedVia: 'manual' }, { summary: `${est.number || 'Estimate'} approved` });
          acceptSideEffects(store, store.get('estimates', est.id), ui);
          if (est.leadId && moduleOn(store.settings(), 'leads')) {
            const l = store.get('leads', est.leadId);
            if (l && l.stage !== 'won') store.update('leads', l.id, { stage: 'won' });
          }
          ui.toast(`${est.number || 'Estimate'} approved`, 'success');
          s.close();
          redraw();
        },
      }),
    ],
  });
}
