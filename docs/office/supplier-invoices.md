# Supplier invoices, parts and prices

Put a supplier's invoice into Fishtape and it becomes a list of parts, each with its price and its
job. After a few invoices you can look up any part, see what you paid before, and see what a job's
material cost. It works for any supplier, and QuickBooks is not needed.

Open **Parts & prices** in the menu. Only owners, admins and the office can see it.

## Getting invoices in

| Way | How |
| --- | --- |
| Drop files | Drag PDFs, Excel files (`.xlsx`), CSVs or photos onto **Parts & prices**. Many at once is fine |
| Scan | On a phone, tap **Scan** and photograph each page. The pages go in as one invoice |
| Watched folder | **Setup**, pick a folder. Fishtape checks it every minute while it is open (Chrome or Edge on a computer) |
| Windows helper | **Setup**, make a key and save the small script. It sends new files from a folder even when Fishtape is closed |
| Email | Have the supplier email invoices to your company's address ([Supplier invoices by email](supplier-email.md)) |

A file can hold **several invoices**: a month saved as one PDF, or a workbook with a sheet for each. Each one
is listed by itself. An **order confirmation** or quote is marked, so it isn't filed as a bill by mistake.

The same file twice is noticed and not added again. If it held several invoices and some are missing from your list
(you took them off, or it was too long for an older version), dropping it in again brings in just those. Files are only read and copied: nothing in your
folder is moved, changed or deleted.

The same invoice as Excel and as PDF counts once. Fishtape keeps the copy that adds up, and the PDF when both do. The other is
shown as a **double** under **Files** and comes back by itself if you remove the first. If you have both, use the PDF.

## Checking an invoice

Open one from the list. The original is on the left and what Fishtape read is on the right.

1. **Look at what is marked.** Fishtape checks that quantity times price makes each line, and that the
   lines make the total. A line that doesn't is marked. Tap a line to change anything on it. One that came with
   only a part number says **Add a description**.
2. **Pick the job.** At the top, choose **One job** or **Choose per item**. A PO that names a job (its number, name,
   address or customer) picks it for you. So does a PO you have filed before: the next invoice with it goes to the same job.
3. **Items for different jobs?** Choose **Choose per item** and pick a job on each item, or tick several and put them on
   a job together. **Split** puts part of one item on another job. You see what each job gets as you go.
4. **Add parts to your price book** if you want them there. You don't have to: prices are tracked either way.
5. **File invoice.** It becomes a bill, and the next one opens.

To have new invoices open with a job on every item, turn on **Setup**, **Choose a job for each item**.

**File all** files every invoice that adds up in one go. An invoice that came as a file is never
filed without a person, however well it reads.

### Freight, reel charges and other extras

Under **As printed on the invoice**, anything charged after the sales total has its own row: freight, reel
charges, a reel deposit, duty. Fishtape reads the ones it finds and names them. To add one yourself, tap
**Freight** or **Other**, type what it is for and the amount. You can rename or remove any of them. The total is
the amount due, after tax.

### US dollars

An invoice in US dollars asks for the rate. Tap the Bank of Canada's rate for that day, or type what your
card was charged. Prices and job costs are kept in Canadian dollars.

### When the supplier isn't recognised

Some files never print the supplier's name. Pick it once and later files laid out the same way are matched.

### When the headings are new

Suppliers call their columns different things. If Fishtape can't tell, it asks **which column is
which**. Answer once and it is remembered for every later invoice with those headings. **Setup**
lists what it remembers, and you can make it forget one.

If your answer reads less of the page than Fishtape does by itself, it keeps its own reading and tells you.

### Scans and photos

A photo holds no text, so either type the lines in or connect your own AI account: **Setup**, then
Claude, ChatGPT or Gemini. The file goes to that provider on your account, and they bill you for it.
Fishtape never uses its own account. You can have scans read by themselves, or tap **Read with AI**
each time. The monthly cap in the AI settings covers this too. An AI reading is checked with the
same arithmetic, and a person still files it. On Gemini's free tier Google may use what you send, so
use a paid key for invoices.

## Prices

- **Prices** lists every part with its last price and whether it went up or down.
- Open a part for its earlier prices, a chart by supplier, and every purchase with its invoice.
- **Changes** shows what went up, what went down, and where another supplier charged you less.
- Prices are per unit and before tax. Wire sold per 1,000 m and conduit sold per 100 are shown per metre or per piece.
- When you last paid something other than your price-book cost, the part page offers **Update cost**. Nothing changes until you tap it.
- The same part under two suppliers' numbers? Link both to one price-book item, and its history joins up.

**Past purchases:** Setup, **Bring in past purchases**, takes a supplier's purchase history or your
own spreadsheet. Choose which sheets to use; one that repeats another is off so nothing counts twice. If a backup
sheet has invoices the main sheet doesn't, those are offered on their own, and you can say no. Projects
in the file can become jobs and new suppliers can be added. It adds to the price history only, never to your
bills. You can undo a whole import.

## Overview

**Overview** shows what you spent, by month, by job and by supplier, what is on no job, what you still have to
pay, and the biggest price changes. Pick a period, a supplier or a job.

## Paying suppliers

**To pay** lists every filed invoice that isn't paid yet, by supplier, with the total and what is overdue.

1. Tap the invoices you paid. Or tap a supplier's box for all of theirs, **Next 50**, or **Tick all**. On a computer, hold Shift to tick a range.
   Narrow the list first by supplier, or by date: **Up to the end of November**.
2. Have a statement? Tap **From a list** and paste the invoice numbers. Dates and amounts beside them don't matter. It tells you
   which numbers it couldn't find.
3. Tap **Mark paid**, pick the date, and add how you paid and the cheque number if you want to keep it.

Made a mistake? Tap **Undo** at the top of the page. Later, open **Paid**, tick them and tap **Mark unpaid**. You can also mark one
invoice paid on its own page. This only keeps track: Fishtape doesn't send any money. If QuickBooks is connected, pay them there, and they
show as paid here by themselves.

**When they are due** comes from the invoice: a printed due date, or terms like NET30. If it prints neither, tap **Set terms** beside the
supplier. That also dates their unpaid invoices that have no due date of their own.

## Jobs

**Jobs** shows what each job bought. Open one for the total with tax, every part with quantity, price
and cost, the suppliers and the invoices. **Print** makes a cost report, on paper or saved as a
PDF: the total, how it adds up, cost by supplier and by month, labour and travel, every part, and every invoice. **CSV** downloads the parts. Material with no job is under
**Stock and shop**. Labour is not in it: that is in [Job costing](job-costing.md).

## Billing the customer

Open a job and tap **Bill the customer**. Set the markup, untick what you don't want to charge, and show every
part or one line. It makes a draft invoice with your logo, name and address (Settings, Company). Parts already
billed are marked and left out next time. On any invoice, **Parts bought** adds a part at your last price
plus markup. Jobs and customer invoices need a plan that has them.

## A copy on your own drive

**Setup**, **A copy on your own drive**: pick a folder or a portable drive. Fishtape saves every filed invoice
there by year and supplier, plus **Parts and prices.xlsx** with all purchases, parts, projects and suppliers.
It keeps up while Fishtape is open in Chrome or Edge on that computer. It is a copy you can open without
Fishtape; the program itself does not run from the drive.

## Fixing a mistake

- Wrong job or part on a filed invoice: open it and change it there, one item or several at once. Prices and job costs follow.
- Wrong part number or description on a filed invoice: open it and tap **Edit** on the item. Its price history moves to the new number.
- Filed by mistake: **Void**, then **Put it back on the list**. Part numbers and descriptions that were missed the first time are filled in.
- A part number or description is missing or wrong on a waiting invoice: tap **More**, then **Read it again** (**Start over** if someone
  changed it). Or tap the item and type it in.
- Added the wrong file, or the same invoices twice: on **Parts & prices**, tap **Files** and open the file. **Remove all** takes the
  whole file out, or tick some invoices and tap **Remove**. **Put back** undoes it.
- A few invoices from the list: tap **Select**, tick them, then **Remove**.
- Removing a filed invoice voids its bill, so its prices and job costs stop counting. One that is marked paid, was billed to a
  customer or is in a closed month stays, and Fishtape says why.
- Not an invoice: **More**, **Not a supplier invoice**. Setup lists what was removed, and you can bring it back.

## Limits

10 MB a file, 500 files a company a day. Up to 400 pages of a PDF are read; a longer one shows which pages were left out.
Old Excel files (`.xls`) have to be saved as `.xlsx` first.

## Security

- The file is untrusted. PDFs and spreadsheets are read in a separate worker with size and time
  limits, and the kind of file is told from its contents, not its name. HTML is shown as text only.
- The AI gets the one file and a fixed form to fill in. It gets no tools and no company records, so text
  hidden in an invoice can't make it do anything. Each reading is logged and counts toward the cap.
- A Windows helper key can only add files. It is shown once, stored as a hash, and an owner or admin can
  stop it at once. A company can have 10.
- Every record is inside its own company (row-level security), and electricians never receive costs.

For developers: [modules/parts.md](../modules/parts.md).
