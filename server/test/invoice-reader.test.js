// Reading any supplier's PDF invoice from its own headings (electrical-app/js/lib/invoice-table.js with
// email/pdf-text.js): six made-up layouts (support/supplier-invoices.js), a scan, remembered columns.
// No database.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { INVOICES, scanPdf } from './support/supplier-invoices.js';
import { invoicePdf } from './support/pdf.js';
import { pdfRead, pdfText } from '../src/email/pdf-text.js';
import { readDocument, packRows, unpackRows, headKey, headerCandidates } from '../../electrical-app/js/lib/invoice-table.js';

const read = async (pdf, layouts) => { const r = await pdfRead(pdf); return { r, d: readDocument({ text: r.text, rows: r.rows, layouts }) }; };

describe('PDF invoices from different suppliers', () => {
  for (const [name, inv] of Object.entries(INVOICES)) {
    test(name, async () => {
      const { r, d } = await read(inv.pdf());
      const x = inv.expect;
      assert.equal(d.readBy, 'table');
      assert.equal(d.supplier?.key ?? null, x.supplier);
      assert.equal(d.number, x.number);
      if (x.po) assert.equal(d.po, x.po);
      if (x.jobRef) assert.equal(d.jobRef, x.jobRef);
      if (x.date) assert.equal(d.date, x.date);
      assert.equal(d.totalCents, x.totalCents);
      if (x.taxes) assert.deepEqual(Object.fromEntries(d.taxes.map((t) => [t.id, t.cents])), x.taxes);
      if (x.credit) assert.equal(d.credit, true);
      if (x.backorders) assert.equal(d.backorders.length, x.backorders, 'a line with nothing shipped is not a purchase');
      if (x.count) assert.equal(d.lines.length, x.count);
      if (x.lines) assert.deepEqual(d.lines.map(({ qty, uom, partNo, amountCents, per }) => ({ qty, uom, partNo, amountCents, per })), x.lines);
      assert.ok(d.lines.every((l) => l.checked), 'every line agrees with its own arithmetic');
      assert.equal(d.addsUp, true);
      assert.deepEqual(d.warnings, []);
      // Stored rows give the same reading later, when a person changes a column.
      const again = readDocument({ text: r.text, rows: unpackRows(JSON.parse(JSON.stringify(packRows(r.rows)))) });
      assert.deepEqual(again.lines, d.lines);
    });
  }

  test('a scan has no text and no rows', async () => {
    const r = await pdfRead(scanPdf());
    assert.equal(r.text.trim(), '');
    assert.deepEqual(r.rows, []);
    assert.equal(r.pages, 1);
    assert.equal(await pdfText(Buffer.from('not a pdf')), '');
  });

  const odd = (amount = '49.80') => invoicePdf({
    top: [[['Invoice No: Z-1', 40]]],
    cols: [{ head: 'Ref', x: 40 }, { head: 'Goods', x: 130 }, { head: 'Nbr', x: 400, right: true }, { head: 'Tarif', x: 480, right: true }, { head: 'Sum', x: 575, right: true }],
    rows: [['AB-100', 'Blue thing', '4', '12.45', amount]], bottom: [[['Subtotal', 450], [amount, 575, true]], [['Total', 450], [amount, 575, true]]],
  });

  test('headings nobody knows: a person names the columns once, and the next invoice reads itself', async () => {
    const first = await read(odd());
    assert.notEqual(first.d.readBy, 'table');
    const cand = headerCandidates(first.r.rows)[0];
    assert.deepEqual(cand.columns.map((c) => c.text), ['Ref', 'Goods', 'Nbr', 'Tarif', 'Sum']);
    const columns = { ref: 'partNo', goods: 'description', nbr: 'qty', tarif: 'price', sum: 'amount' };
    const signature = cand.columns.map((c) => headKey(c.text)).sort().join('|');
    const { d } = await read(odd('49.80'), { [signature]: { columns } });
    assert.equal(d.readBy, 'table');
    assert.equal(d.layout.remembered, true);
    assert.deepEqual([d.lines[0].partNo, d.lines[0].qty, d.lines[0].price, d.lines[0].amountCents, d.lines[0].checked], ['AB-100', 4, 12.45, 4980, true]);
  });

  test('a line whose numbers disagree is flagged, never quietly accepted', async () => {
    const pdf = invoicePdf({
      top: [[['Invoice No: Z-2', 40]]],
      cols: [{ head: 'Part No', x: 40 }, { head: 'Description', x: 130 }, { head: 'Qty', x: 400, right: true }, { head: 'Price', x: 480, right: true }, { head: 'Amount', x: 575, right: true }],
      rows: [['AB-100', 'Blue thing', '4', '12.45', '59.80'], ['AB-200', 'Red thing', '2', '1.00', '2.00']], bottom: [[['Subtotal', 450], ['51.80', 575, true]], [['Total', 450], ['51.80', 575, true]]],
    });
    const { d } = await read(pdf);
    assert.deepEqual(d.lines.map((l) => [l.checked, l.flags]), [[false, ['math']], [true, []]]);
    assert.equal(d.addsUp, false);
    assert.match(d.warnings.join(' '), /do not add up to the subtotal/);
  });
});
