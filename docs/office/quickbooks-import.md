# Moving from QuickBooks Online into Fishtape

For the office: how to bring a company's lists out of QuickBooks Online (QBO) and into Fishtape.
It takes about 20 minutes. Nothing in QuickBooks is changed.

In the app: **Import & export → Import → "Moving from QuickBooks Online? Do these in order"**.
Tapping a step picks the right import and the QuickBooks format for you.

## What comes over, and what doesn't

| From QuickBooks | Into Fishtape | Notes |
| --- | --- | --- |
| Customers | Clients | Name, company, email, phone, billing address, notes. Company names make a commercial client. |
| Products and services | Price book | Name, SKU, description, sales price → sell price, purchase cost → cost, quantity on hand (into the shop location). |
| Vendors | Suppliers | Name, company, contact person, email, phone, address, your account number, terms. **Do this before supplier invoices start arriving by email**: EECOL / Nedco invoices are matched to these suppliers. |
| Employees | Employees | Name, email, phone, pay rate (hourly cost rate), active. Employee records do not give anyone a login; invite people under Account. |
| Open invoices, bills, payments, balances, history | — | Stay in QuickBooks. Finish collecting open invoices there, or enter what is still owing as new invoices / bills in Fishtape. |
| Chart of accounts, journal entries, payroll, tax filings | — | Fishtape has no general ledger yet; QuickBooks stays the books (see [the accounting plan](../BACKLOG.md)). |

## Steps

Do them in this order: customers first so jobs can find them, suppliers before supplier emails.

1. **Customers.** In QuickBooks: **Sales → Customers** (or **Get paid & pay → Customers**) → the
   **Export to Excel** icon above the list. Or **Reports → Customer Contact List → Export to Excel**.
   In Fishtape: step 1 → **Choose a file** → pick the `.xlsx`.
2. **Products and services.** QuickBooks: **Sales → Products and services → Export to Excel**.
   Fishtape: step 2 → choose the file.
3. **Vendors → Suppliers.** QuickBooks: **Expenses → Vendors** (or **Get paid & pay → Vendors**) →
   **Export to Excel**, or **Reports → Vendor Contact List → Export to Excel**. Fishtape: step 3.
4. **Employees.** QuickBooks: **Payroll → Employees → Export**, or **Reports → Employee Contact
   List → Export to Excel**. Fishtape: step 4.

For each file Fishtape then:

- **Matches the columns** for you (Fishtape field → column in your file, with an example value).
  Change any that look wrong; "— not imported —" leaves a field out.
- **Checks every row** and shows **New / Update / Skip / Error** before anything is saved.
  Rows already in Fishtape are skipped (matched by email, phone or name; items by SKU). Pick
  **Update existing** instead to fill in only the fields the file has.
- **Download problems** gives a CSV of the rows with errors or warnings to fix and import again.
- **Import** saves the rows. **History → Undo** removes what that import added (on the device that
  ran it) and puts back anything it changed.

## Checks after importing

- Clients: open a few; check the address and that companies are marked commercial.
- Price book: check a few sell prices and units (`ea`, `ft`, `100ft`...).
- Suppliers: open EECOL (or your main wholesaler) and check the email address and account number.
  Supplier invoices by email match on the sender's address, so the address QuickBooks has must be
  the one their invoices come from. See [supplier invoices by email](supplier-email.md).
- Employees: set roles and licence numbers; invite the people who need a login.

## Going the other way

**Import & export → Export** writes QuickBooks import files for customers and invoices, and a
payments list, for a bookkeeper who stays on QuickBooks. Formats and limits:
[docs/code/imports.md](../code/imports.md#quickbooks-online-canada-exports).

## For developers

Presets live in `electrical-app/js/lib/importers.js` (`qbo-customers`, `qbo-products`,
`qbo-vendors`, `qbo-employees`); the screen is `electrical-app/js/modules/import.js`; tests in
`electrical-app/tests/imports.test.mjs`. Intuit doesn't publish the export column names; the presets
match the report columns and the import-template names. **VERIFY** each against a real TG Electrical
export and adjust the `headers` lists if a column isn't picked up.
