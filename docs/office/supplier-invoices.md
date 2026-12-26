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

The same file twice is noticed and not added again. Files are only read and copied: nothing in your
folder is moved, changed or deleted.

## Checking an invoice

Open one from the list. The original is on the left and what Fishtape read is on the right.

1. **Look at what is marked.** Fishtape checks that quantity times price makes each line, and that the
   lines make the total. A line that doesn't is marked.
2. **Pick the job.** A PO that names a job picks it for you. That job covers every line that has none of its own.
3. **Put single lines on other jobs.** Tap the job on a line, or **Split** a line when part of it went elsewhere.
4. **Add parts to your price book** if you want them there. You don't have to: prices are tracked either way.
5. **File invoice.** It becomes a bill, and the next one opens.

**File all** files every invoice that adds up in one go. An invoice that came as a file is never
filed without a person, however well it reads.

### When the headings are new

Suppliers call their columns different things. If Fishtape can't tell, it asks **which column is
which**. Answer once and it is remembered for every later invoice with those headings. **Setup**
lists what it remembers, and you can make it forget one.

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
own spreadsheet. It adds to the price history only, never to your bills. You can undo a whole import.

## Jobs

**Jobs** shows what each job bought. Open one for the total with tax, every part with quantity, price
and cost, the suppliers and the invoices. Print it or download a CSV. Material with no job is under
**Stock and shop**. Labour is not in it: that is in [Job costing](job-costing.md).

## Fixing a mistake

- Wrong job or part on a filed invoice: open it and change it there. Prices and job costs follow.
- Filed by mistake: **Void**, then **Put it back on the list**.
- Not an invoice: **More**, **Not a supplier invoice**. Setup lists what was removed, and you can bring it back.

## Limits

10 MB a file, 500 files a company a day. A PDF over 8 MB, or past its 8th page, is not read by itself.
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
