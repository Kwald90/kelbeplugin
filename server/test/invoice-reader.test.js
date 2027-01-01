// Reading any supplier's PDF invoice from its own headings (electrical-app/js/lib/invoice-table.js with
// email/pdf-text.js): six made-up layouts (support/supplier-invoices.js), a scan, remembered columns.
// No database.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { INVOICES, bilingualPdf, boldTwicePdf, makerApartPdf, reelCreditPdf, scanPdf } from './support/supplier-invoices.js';
import { invoicePdf } from './support/pdf.js';
import { pdfRead, pdfText, rowsFromItems } from '../src/email/pdf-text.js';
import { readDocument, packRows, unpackRows, headKey, headerCandidates, signatureOf } from '../../electrical-app/js/lib/invoice-table.js';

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

  test('a price column and its per column set close together are still two columns', async () => {
    const pdf = invoicePdf({
      top: [[['WESTBURNE', 40]], [['Invoice Number: 7709001', 360]]],
      cols: [{ head: 'PRODUCT', x: 40 }, { head: 'DESCRIPTION', x: 125 }, { head: 'QTY', x: 395, right: true }, { head: 'PRICE', x: 480, right: true }, { head: 'PER', x: 490 }, { head: 'AMOUNT', x: 575, right: true }],
      rows: [['QO120', 'BREAKER 1P 20A', '10', '14.90', 'E', '149.00'], ['EMT050', 'CONDUIT EMT 1/2 IN', '100', '66.00', 'C', '66.00']],
      bottom: [[['SUBTOTAL', 480, true], ['215.00', 575, true]], [['GST 5%', 480, true], ['10.75', 575, true]], [['TOTAL DUE', 480, true], ['225.75', 575, true]]],
    });
    const { d } = await read(pdf);
    assert.deepEqual(d.lines.map((l) => [l.partNo, l.qty, l.price, l.per, l.amountCents, l.checked]), [['QO120', 10, 14.9, 1, 14900, true], ['EMT050', 100, 66, 100, 6600, true]]);
  });
});

describe('headings in two languages, and bold printed twice', () => {
  const line = (l) => [l.partNo, l.mfrNo || null, l.description, l.qty, l.uom, l.price, l.per, l.amountCents, l.checked];

  test('four rows of headings: every price, the description under its number, and reels as a charge after the sales total', async () => {
    const { d } = await read(bilingualPdf());
    assert.equal(d.readBy, 'table');
    assert.deepEqual(d.lines.map(line), [
      ['IO-700A0BC1-01', '51020304', 'THHN 10 SOL CU GY 1000C', 1000, 'M', 950.5, 1000, 95050, true],
      ['ZX-8841', null, 'GROUND CLAMP BRONZE 1/2 TO 1 IN ROD', 4, null, 12.25, 1, 4900, true],
      ['7ZZ-0603', null, '6-3C CABLE STR AL 90C 600V BLK', 200, 'M', 3.1, 1, 62000, true],
    ]);
    assert.deepEqual([d.subtotalCents, d.charges, d.chargesCents], [161950, [{ label: 'Reel charges', cents: 15000 }], 15000]);
    assert.deepEqual(d.taxes.map((t) => [t.id, t.cents]), [['PST', 11337], ['GST', 8848]]);
    assert.deepEqual([d.number, d.po, d.supplier.key, d.totalCents, d.addsUp, d.warnings], ['700100200', 'J-4410 SHED', 'anixter', 197135, true, []]);
    assert.deepEqual([d.terms, d.dueDate || null], ['NET EONM', null], 'the terms under their heading, not the heading beside it');
  });

  test('columns picked on one of the four rows never beat a reading that adds up', async () => {
    const own = await read(bilingualPdf());
    const cand = headerCandidates(own.r.rows).find((c) => c.columns.some((x) => x.text === 'ITEM PART NUMBER /'));
    const roles = { 'ITEM PART NUMBER /': 'partNo', 'COMMANDÉE': 'ordered', 'EXPÉDIÉ': 'shipped', 'UNIT PRICE /': 'price', 'EXTENDED AMT': 'amount' };
    const signature = signatureOf(cand.columns), columns = Object.fromEntries(cand.columns.map((c) => [headKey(c.text), roles[c.text] || 'ignore']));
    const { d } = await read(bilingualPdf(), { [signature]: { columns } });
    assert.deepEqual(d.lines.map(line), own.d.lines.map(line));
    assert.deepEqual([d.addsUp, d.layout.refused, d.layout.remembered], [true, signature, false]);
  });

  test('reels sent back: a credit that adds up with nothing bought on it', async () => {
    const { d } = await read(reelCreditPdf());
    assert.deepEqual([d.credit, d.lines, d.charges, d.chargesCents, d.totalCents, d.addsUp], [true, [], [{ label: 'Reel charges', cents: -15000 }], -15000, -15750, true]);
  });

  test('bold printed twice is read once, the maker goes with the number, and the total is the one after tax', async () => {
    const { r, d } = await read(boldTwicePdf());
    assert.ok(!/BUSBAR 3P 12\s*BUSBAR|4040|QQDQQD/.test(r.text), 'nothing doubled');
    assert.deepEqual(d.lines.map(line), [
      ['QQA RIG COND 1-1/2', null, 'GALV RIGID CONDUIT', 20, null, 940.1, 100, 18802, true],
      ['QQB 4410', null, '(88123) 1" PVC BUSHING', 3, null, 10, 1, 3000, true],
      ['QQD M9X312', null, 'BUSBAR 3P 12', 40, null, 11.5, 1, 46000, true],
    ]);
    assert.deepEqual(d.backorders.map((b) => [b.partNo, b.description]), [['QQC ZB9-2', 'NOT SHIPPED YET']]);
    assert.deepEqual([d.number, d.subtotalCents, d.taxes, d.totalCents, d.addsUp], ['ZZ 0400123', 67802, [{ id: 'GST', label: 'GST', cents: 3390 }, { id: 'PST', label: 'PST', cents: 4746 }], 75938, true]);
    assert.equal(d.terms, '2% 10TH FOLLOW NET30', 'printed under the items, beside the totals');
  });

  test('the maker in a column of its own; boxes of stars and notices are not the description', async () => {
    const { d } = await read(makerApartPdf());
    assert.deepEqual(d.lines.map(line), [
      ['QQI 40-120', null, 'WIRE CONN GRY 100/CTN', 2, null, 13, 1, 2600, true],
      ['QQI 40-121', null, 'WIRE CONN BLU 100/CTN', 10, null, 13.97, 1, 13970, true],
    ]);
    assert.deepEqual([d.number, d.totalCents, d.addsUp], ['ZZ 0400124', 18559, true]);
  });

  test('an invoice stored before that, with its bold still doubled, reads right the next time', async () => {
    const { r, d } = await read(boldTwicePdf());
    // As pdf-text.js used to keep it: both printings in one cell.
    const old = r.rows.map((row) => ({ ...row, cells: row.cells.map((c) => (row.y > 315 && row.y < 325 || /^40 QQD|^M9X312|^460|^BUSBAR/.test(c.s)
      ? { ...c, s: `${c.s}${c.s}`, parts: (c.parts || [{ s: c.s, x: c.x, x2: c.x2 }]).flatMap((p) => [p, p]) } : c)) }));
    assert.ok(old.some((row) => row.cells.some((c) => /460\.00460\.00/.test(c.s))));
    const again = readDocument({ text: '', rows: unpackRows(JSON.parse(JSON.stringify(packRows(old)))) });
    assert.deepEqual(again.lines, d.lines);
    assert.equal(again.addsUp, true);
  });

  test('the same number twice on one row is two numbers', () => {
    const it = (str, x) => ({ str, width: 12, transform: [1, 0, 0, 1, x, 500] });
    assert.deepEqual(rowsFromItems([it('300', 100), it('300', 160), it('300', 160.4)])[0].cells.map((c) => c.s), ['300', '300']);
  });
});
