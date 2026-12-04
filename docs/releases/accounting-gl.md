# Fishtape Books: a general ledger for electrical contractors (design 2026-12-01)

Kelvin's ask (2026-12-01): "a full Sage 300 / Sage 50 type of accounting module … all the reports, all
the audits, KPIs", built into Fishtape so QuickBooks can be cancelled ("one app, one thing"). Before this,
Fishtape ran the operational side and QuickBooks Online was the books ([accounting survey](../modules/books.md);
[BACKLOG.md:147](../BACKLOG.md)). This is the design and its build status.

## Status

**Phase 1 built 2026-12-01 (v0.29.0).** Kelvin's call: build it now, sensible defaults, no waiting on an
accountant. What's in:
- Migration 0189: `gl_accounts`, `gl_entries`, `gl_lines`, `gl_settings` and `gl_problems`.
  Entries are append-only; a deferred trigger checks the balance; RLS per company.
- `electrical-app/js/lib/ledger.js`: the posting rules, the default contractor chart, and the
  reports (trial balance, P&L, balance sheet, account detail, KPIs), plus opening balances from a trial
  balance.
- `server/src/services/ledger.js`: posts on every invoice, payment and bill write
  (`afterLedgerWrite`, never fails the write; problems go to `gl_problems`), `syncAll`, and
  `postEntry`.
- `server/src/routes/v1/ledger.js`: `/api/v1/ledger/*` (status, setup, accounts, account-list
  import, entries, manual and reversing entries, opening balances, re-post, reports).
- The Accounting screen: `#/ledger`, `electrical-app/js/modules/ledger.js`.
- Tests: `electrical-app/tests/ledger.test.mjs` and `server/test/ledger.test.js`.

Defaults chosen:
- Accrual basis.
- Holdback in its own receivable and payable accounts.
- PST/RST on purchases is a cost; GST/HST are input tax credits; QST is an input tax refund.
- Cash, cheques and card slips go to Undeposited funds; transfers go to the bank; Stripe goes to
  Stripe clearing, net of fees.
- Paid bills post Accounts payable → bank on the date they were paid.

**Phases 2 and 3 built 2026-12-04 (v0.30.0)**, except budgets and comparatives:
- Pay bills: AP aging, cheque and EFT runs (one payment per supplier, entry source `cheque:<id>`),
  printed cheques and remittances, void (reverses the entry, reopens the bills). While QuickBooks
  Online is connected it pays the bills and the run is refused.
- Bank reconciliation for any balance sheet account: statement import (CSV, OFX/QFX), auto-match
  by amount within 10 days, ticks, record bank fees and interest from statement lines, finish at
  zero difference, reopen the latest.
- GST/HST, PST and QST returns from the tax account balances (GST/HST lines 101, 105, 108, 109),
  filing posts the net to 2130/2140/2150, payment or refund posts from the bank, optional book lock.
- Year-end close: income and expenses closed to retained earnings on the fiscal year end, optional
  book lock, reopen with a reason.
- Migration 0190; routes in `server/src/routes/v1/ledger-ops.js`; rules in
  `electrical-app/js/lib/ledger-ops.js`; screens in `electrical-app/js/lib/ledger-ops-ui.js`.

Next: budgets and comparatives, payroll posting (phase 4), then cut-over.

## Principles

1. **Double entry, append-only.** Every posting is a balanced journal entry (debits = credits, in
   cents, per entry). Posted entries are never edited or deleted. Corrections are reversing entries.
   Same hash-chained audit as `audit_events`.
2. **Subledgers post automatically.** Invoices, payments, bills, bill payments, payroll runs, stock
   moves and Stripe payouts each post their own entry when they reach a posting state. Nobody types
   journal entries for routine work. Manual journal entries are for accountants, with a reason.
3. **Periods close.** The existing books lock (`period_locks`, `write-guards.js`) becomes the GL
   period close. Fiscal years have a year-end close that rolls income and expenses into retained
   earnings.
4. **Canadian contractor first:**
   - GST/HST, PST/RST and QST with input tax credits;
   - holdback receivable and payable;
   - WIP over/under billing;
   - T4/T5018;
   - CRA-ready reports.
5. **Run in parallel before switching.** For at least one full month both QuickBooks and Fishtape
   post. The trial balances must match to the cent before QuickBooks is retired. QuickBooks stays an
   option (export and sync stay).

## Data model (new tables, tenant-scoped, RLS like the rest)

| Table | Holds |
| --- | --- |
| `gl_accounts` | Chart of accounts: number, name, type (asset, liability, equity, income, cogs, expense), sub-type (bank, AR, AP, GST payable, ITC, holdback, WIP, retained earnings…), parent, active, tax default. Seeded with a contractor chart; importable from QuickBooks' chart (CSV). |
| `gl_periods` | Fiscal years and months: open / closed (ties to `period_locks`). |
| `gl_entries` | Journal header: date, period, source (`invoice:<id>`, `payment:<id>`, `bill:<id>`, `payroll:<run>`, `manual`, `reversal:<id>`, `yearend`), memo, posted_by, posted_at, reverses, hash chain. |
| `gl_lines` | Lines: entry, account, debit_cents, credit_cents, job_id, cost_code, class/department, tax code, customer/vendor. CHECK one side only. |
| `bank_accounts` / `bank_lines` / `bank_recs` | Bank and card accounts, imported statement lines (CSV/OFX, later a feed), reconciliations with their cleared lines and difference. |
| `bill_payments` | Paying suppliers: cheque/EFT/card, applied to bills, cheque numbers, void. |
| `tax_returns` | GST/HST (and PST/RST) return periods: lines 101–115 worked out, filed date, payment. |
| `budgets` | Annual budgets per account (and per job from the estimate, which exists already). |

A trigger refuses any `gl_entries` row whose lines don't balance, and any posting into a closed period.

## Posting rules (the heart: one function per source, pure, tested)

| Source | Debit | Credit |
| --- | --- | --- |
| Invoice sent | AR (total) | Income by line type (labour, material, other), GST/HST payable, PST payable; holdback retained → Holdback receivable instead of AR |
| Deposit invoice | AR | Customer deposits (liability) |
| Payment received | Bank / Undeposited / Stripe clearing | AR |
| Stripe payout | Bank, Stripe fees | Stripe clearing |
| Supplier bill | Materials/subtrade cost (job, cost code), ITC receivable | AP; holdback payable when retained |
| Bill payment | AP | Bank |
| Paid receipt (card) | Cost, ITC | Credit card liability |
| Stock received / used | Inventory / Job cost | GRNI / Inventory |
| Payroll run (from provider) | Wages expense by job (from time entries), employer CPP/EI/WCB | Wages payable, source deductions payable |
| WIP month-end | Over/under billing adjustment (from `costing.js` WIP) | Billings in excess / costs in excess |
| RST self-assessment | Cost | RST payable |

`lib/month-end.js` already builds the accrual journal and `lib/costing.js` the WIP figures. Those become
real postings instead of a CSV.

## Reports (Sage 50/300 parity list)

- **Financial:** trial balance; balance sheet; income statement (comparative, by month, by job or
  department); cash flow; GL detail; journal listing.
- **Receivables:** aging (exists, moves onto the GL), customer statements (exist), sales by customer
  or item.
- **Payables:** aging, vendor history, cash requirements, cheque register, T5018.
- **Tax:** GST/HST return worksheet (net tax, ITCs), PST/RST, QST.
- **Bank:** reconciliation report, outstanding items.
- **Jobs:** job profit (exists), WIP schedule (exists, now tied to the GL), committed cost, budget vs
  actual.
- **Payroll:** payroll journal / register, remittance summary (from the provider's run).
- **Audit:**
  - entries by user and date;
  - changes after close (refused writes log, exists);
  - reversals;
  - the hash-chain verification (exists in HQ).

## KPIs (dashboard)

The KPIs are below. Each is drillable to the entries behind it.
- Gross margin % by month and by job type.
- Revenue per labour hour.
- Backlog (signed, not yet billed).
- Working capital and the current ratio.
- DSO (exists) and DPO.
- Cash runway.
- Overhead recovery vs break-even (`reports.js` break-even exists).
- Over/under billing.
- Holdback outstanding.
- Tax owing.

## Phases

1. **Ledger core.** The chart of accounts (import from QuickBooks), the tables, posting engine,
   invoices/payments/bills posting, and trial balance, P&L, balance sheet and GL detail. Shadow mode:
   it posts, but QuickBooks stays the books.
2. **AP and bank.** Bill payments and cheque runs, AP aging, bank/card accounts, statement import and
   reconciliation.
3. **Tax and period close.** GST/HST and PST/RST returns, year-end close, budgets, comparatives.
4. **Payroll posting and KPIs.** Payroll runs from the provider (Wagepoint/Payworks) post to the GL;
   the KPI dashboard.
5. **Cut-over.** A month of parallel running, the trial balances reconciled, opening balances
   confirmed by the accountant, then QuickBooks becomes optional.

Each phase ships behind the `books` module switch, with unit tests for every posting rule (balanced,
right accounts, tax and holdback) and server tests for the trigger, RLS and period lock.

## Questions for the accountant

1. Chart of accounts: import QuickBooks' as-is, or start from a standard contractor chart and map?
2. Revenue recognition for fixed-price jobs: percentage-of-completion (WIP entries monthly) or completed
   contract? Fishtape computes both today.
3. Holdback: separate receivable/payable accounts (recommended), or a memo?
4. Payroll: post summary entries from the provider's journal, or per employee?
5. Inventory: perpetual (stock moves post) or periodic (count adjustments only)?
6. The cut-over date and who signs off the opening balances.
