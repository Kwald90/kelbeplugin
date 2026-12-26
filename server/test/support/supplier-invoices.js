// Made-up invoices in the ways different wholesalers lay them out. None of these is a real supplier's
// template: the names are only there so supplier detection has something to find, and every number,
// person, part number and address is invented. Each entry says what a correct reading is.
import { invoicePages, invoicePdf, pdfFromPages } from './pdf.js';
import { buildXlsx } from '../../../electrical-app/js/lib/xlsx.js';

const L = (qty, uom, partNo, amountCents, per = 1) => ({ qty, uom, partNo, amountCents, per });

export const INVOICES = {
  // Part number first, stacked headings, price unit in its own column, empty back-order cells.
  westburneStyle: {
    pdf: () => invoicePdf({
      top: [[['WESTBURNE', 40, false, 14]], [['Invoice Number: 7704512', 360]], [['Invoice Date: 2026-11-18', 360], ['Customer PO: 2217 PEMBINA', 40]], [['Sold To: SAMPLE ELECTRIC LTD', 40]]],
      cols: [{ head: ['PRODUCT', 'CODE'], x: 40 }, { head: 'DESCRIPTION', x: 125 }, { head: ['QTY', 'ORDERED'], x: 345, right: true }, { head: ['QTY', 'SHIPPED'], x: 395, right: true }, { head: ['QTY', 'B/O'], x: 425, right: true }, { head: ['UNIT', 'PRICE'], x: 480, right: true }, { head: 'PER', x: 490 }, { head: ['EXTENDED', 'AMOUNT'], x: 575, right: true }],
      rows: [
        ['QO120', 'BREAKER 1P 20A 120/240V PLUG ON', '12', '12', '', '13.10', 'E', '157.20'],
        ['NMD14/2150', 'NMD90 14/2 WHITE 150M', '300', '300', '', '1,212.50', 'M', '363.75'],
        ['EMT050', 'CONDUIT EMT 1/2 IN X 10 FT', '200', '150', '50', '68.40', 'C', '102.60'],
        { note: 'CUT TO LENGTH AT BRANCH', col: 1 },
        ['5320WCP', 'RECEPTACLE DUPLEX 15A TR WHITE', '50', '0', '50', '1.89', 'E', '0.00'],
      ],
      bottom: [[['SUBTOTAL', 480, true], ['623.55', 575, true]], [['GST 5%', 480, true], ['31.18', 575, true]], [['TOTAL DUE', 480, true], ['654.73', 575, true]]],
    }),
    expect: { supplier: 'westburne', number: '7704512', po: '2217 PEMBINA', date: '2026-11-18', totalCents: 65473, backorders: 1,
      lines: [L(12, null, 'QO120', 15720), L(300, null, 'NMD14/2150', 36375, 1000), L(150, null, 'EMT050', 10260, 100)] },
  },
  // Quantity last but one, no price unit printed at all (C and M have to be worked out), two taxes.
  anixterStyle: {
    pdf: () => invoicePdf({
      top: [[['ANIXTER CANADA', 40, false, 13], ['INVOICE', 500, false, 13]], [['Invoice #', 400], ['ANX-551029', 480]], [['Date', 400], ['Nov 20, 2026', 480]], [['P.O. #', 400], ['J-1043', 480]]],
      cols: [{ head: 'Ln', x: 40 }, { head: 'Catalog No.', x: 65 }, { head: 'Item Description', x: 165 }, { head: 'Net Price', x: 420, right: true }, { head: 'Qty', x: 465, right: true }, { head: 'UM', x: 475 }, { head: 'Total', x: 575, right: true }],
      rows: [
        ['1', 'CAT6-CMR-BLU', 'CAT6 CMR 4PR 23AWG BLUE', '412.00', '1000', 'FT', '412.00'],
        ['2', 'RW90-3C10', 'RW90 10AWG 3C COPPER', '3,180.0000', '75', 'M', '238.50'],
        ['3', 'JACK-C6-WH', 'CAT6 JACK WHITE', '6.4500', '24', 'EA', '154.80'],
        ['4', '1900-BOX', '4 SQUARE BOX 1-1/2 DEEP', '187.5000', '40', 'EA', '75.00'],
      ],
      bottom: [[['Sub-Total', 420], ['880.30', 575, true]], [['GST', 420], ['44.02', 575, true]], [['RST', 420], ['61.62', 575, true]], [['Total', 420], ['985.94', 575, true]]],
    }),
    expect: { supplier: 'anixter', number: 'ANX-551029', po: 'J-1043', date: '2026-11-20', totalCents: 98594, taxes: { GST: 4402, RST: 6162 },
      lines: [L(1000, 'FT', 'CAT6-CMR-BLU', 41200, 1000), L(75, 'M', 'RW90-3C10', 23850, 1000), L(24, 'EA', 'JACK-C6-WH', 15480), L(40, 'EA', '1900-BOX', 7500, 100)] },
  },
  // A small counter shop: description first, no part numbers, no per, discount column.
  counterStyle: {
    pdf: () => invoicePdf({
      top: [[["COBBE'S PLUMBING HEATING & ELECTRIC", 40, false, 12]], [['Invoice: 88213', 40], ['Date: 11/24/2026', 300]], [['Job: FARM SHOP', 40]]],
      cols: [{ head: 'Description', x: 40 }, { head: 'Quantity', x: 300, right: true }, { head: 'Price', x: 380, right: true }, { head: 'Disc %', x: 450, right: true }, { head: 'Amount', x: 575, right: true }],
      rows: [['GFCI receptacle 20A white', '6', '32.50', '', '195.00'], ['Teck 90 connector 3/4', '10', '9.80', '15', '83.30'], ['Marrette 33 orange box/100', '2', '14.25', '', '28.50']],
      bottom: [[['Subtotal', 450], ['306.80', 575, true]], [['GST', 450], ['15.34', 575, true]], [['PST', 450], ['21.48', 575, true]], [['Total', 450], ['343.62', 575, true]]],
    }),
    expect: { supplier: 'cobbes', number: '88213', jobRef: 'FARM SHOP', date: '2026-11-24', totalCents: 34362, lines: [L(6, null, null, 19500), L(10, null, null, 8330), L(2, null, null, 2850)] },
  },
  // Two pages with the headings repeated, 55 lines.
  longInvoice: {
    pdf: () => invoicePdf({
      top: [[['PRAIRIE WIRE & SUPPLY', 40, false, 13]], [['Invoice No: PW-9001', 40], ['Invoice Date: 2026-10-02', 300]]],
      cols: [{ head: 'Part No', x: 40 }, { head: 'Description', x: 130 }, { head: 'Qty Shipped', x: 400, right: true }, { head: 'UOM', x: 415 }, { head: 'Unit Price', x: 500, right: true }, { head: 'Extension', x: 575, right: true }],
      rows: Array.from({ length: 55 }, (_, i) => [`PW-${1000 + i}`, `WIDGET SIZE ${i + 1}`, String(i + 1), 'EA', '2.00', ((i + 1) * 2).toFixed(2)]), perPage: 40,
      bottom: [[['Subtotal', 450], ['3,080.00', 575, true]], [['GST', 450], ['154.00', 575, true]], [['Invoice Total', 450], ['3,234.00', 575, true]]],
    }),
    expect: { supplier: null, number: 'PW-9001', date: '2026-10-02', totalCents: 323400, count: 55 },
  },
  // A return.
  creditMemo: {
    pdf: () => invoicePdf({
      top: [[['NEDCO', 40, false, 14], ['CREDIT MEMO', 450]], [['Credit Memo No: CM-4410', 40], ['Date: 2026-11-28', 300]]],
      cols: [{ head: 'Qty', x: 60, right: true }, { head: 'Unit', x: 70 }, { head: 'Item', x: 110 }, { head: 'Description', x: 200 }, { head: 'Price', x: 480, right: true }, { head: 'Amount', x: 575, right: true }],
      rows: [['-4', 'EA', 'QO120', 'BREAKER 1P 20A', '13.10', '-52.40']],
      bottom: [[['Subtotal', 450], ['-52.40', 575, true]], [['GST', 450], ['-2.62', 575, true]], [['Total', 450], ['-55.02', 575, true]]],
    }),
    expect: { supplier: 'nedco', number: 'CM-4410', date: '2026-11-28', totalCents: -5502, credit: true, lines: [L(-4, 'EA', 'QO120', -5240)] },
  },
  // French headings.
  frenchStyle: {
    pdf: () => invoicePdf({
      top: [[['GUILLEVIN INTERNATIONAL', 40, false, 13]], [['Invoice No: G-220114', 40], ['Date: 2026-11-05', 300]]],
      cols: [{ head: 'Article', x: 40 }, { head: 'Designation', x: 130 }, { head: 'Quantite', x: 380, right: true }, { head: 'Unite', x: 395 }, { head: 'Prix', x: 490, right: true }, { head: 'Montant', x: 575, right: true }],
      rows: [['LED-A19-9W', 'AMPOULE DEL A19 9W', '20', 'EA', '3.35', '67.00'], ['T8-LED-4', 'TUBE DEL T8 4 PI', '25', 'EA', '7.20', '180.00']],
      bottom: [[['Sub-total', 450], ['247.00', 575, true]], [['TPS', 450], ['12.35', 575, true]], [['Total', 450], ['259.35', 575, true]]],
    }),
    expect: { supplier: 'guillevin', number: 'G-220114', totalCents: 25935, lines: [L(20, 'EA', 'LED-A19-9W', 6700), L(25, 'EA', 'T8-LED-4', 18000)] },
  },
};

/** A page with a picture and no text, like a scan. */
export const scanPdf = () => pdfFromPages([[]]);

// ---- real-world trouble, with invented names and numbers --------------------------------------------

const PARTS = [{ head: 'Part Number', x: 40 }, { head: 'Description', x: 150 }, { head: 'Qty', x: 380, right: true }, { head: 'Unit Price', x: 470, right: true }, { head: 'Amount', x: 575, right: true }];
/** A US web supplier: US dollars, duty beside the totals, and the ship-to is another wholesaler's counter. */
export const usInvoice = ({ number, rows, duty = null, date = '07/25/2026', perPage = 40 }) => {
  const sub = rows.reduce((s, r) => s + Number(r[4]), 0), total = sub + (duty || 0);
  return {
    top: [[['AUTOMATIONDIRECT', 40, false, 14], ['INVOICE', 500, false, 13]], [['Invoice Number', 400], ['Invoice Date', 500]], [[number, 400], [date, 500]],
      [['Bill To:', 40], ['Ship To:', 300]], [['SAMPLE ELECTRIC LTD', 40], ["COBBE'S PLUMBING HEATING & ELECTRIC", 300]], [['12 MADE UP ROAD', 40], ['88 NOWHERE AVE', 300]], [['All amounts are in US Dollars', 40]]],
    cols: PARTS, rows, perPage,
    bottom: [[['Subtotal', 470, true], [sub.toFixed(2), 575, true]], ...(duty ? [[['Duty', 470, true], [duty.toFixed(2), 575, true]]] : []), [['Total', 470, true], [total.toFixed(2), 575, true]]],
  };
};
const US_ONE = usInvoice({ number: '7100200', rows: [['PLC-CPU-1', 'CONTROLLER CPU 8 IN 6 OUT', '1', '52.50', '52.50']] });
const US_TWO = usInvoice({ number: '7100208', duty: 2.34, perPage: 4, rows: [['PS-24-5', 'POWER SUPPLY 24VDC 5A', '2', '61.25', '122.50'], ['TB-4-GY', 'TERMINAL BLOCK 4MM GREY', '100', '0.85', '85.00'], ['RLY-24', 'RELAY 24VDC DPDT', '10', '7.10', '71.00'], ['SKT-8', 'RELAY SOCKET 8 PIN', '10', '4.05', '40.50'], ['ENC-1210', 'ENCLOSURE 12X10X6', '1', '96.00', '96.00']] });
/** Two invoices saved as one PDF; the second is two pages long. */
export const monthPdf = () => pdfFromPages([...invoicePages(US_ONE), ...invoicePages(US_TWO)]);
export const usPdf = () => invoicePdf(usInvoice({ number: '7100333', duty: 19.18, rows: [['HMI-7', 'TOUCH PANEL 7 IN', '1', '299.00', '299.00'], ['CBL-PRG', 'PROGRAMMING CABLE', '3', '24.99', '74.97']] }));

/** Somebody small with a letterhead and no record anywhere: one line of work, GST on the line and at the bottom. */
export const letterheadPdf = (number = '2051') => invoicePdf({
  top: [[['Northline Boring Inc', 40, false, 13]], [['Box 14, Anytown MB R0A 0A0', 40]], [['accounts@northline.example', 40]], [['INVOICE', 40, false, 13]],
    [['BILL TO', 40], ['INVOICE', 380], [number, 460]], [['Sample Electric', 40], ['DATE', 380], ['14/05/2026', 460]], [['12 Made Up Road', 40], ['TERMS', 380], ['Net 30', 460]], [['', 40], ['DUE DATE', 380], ['13/06/2026', 460]]],
  cols: [{ head: 'DESCRIPTION', x: 40 }, { head: 'TAX', x: 330 }, { head: 'QTY', x: 400, right: true }, { head: 'RATE', x: 480, right: true }, { head: 'AMOUNT', x: 575, right: true }],
  rows: [['Bore 4 inch conduit under road', 'GST', '200', '20.00', '4,000.00']],
  bottom: [[['SUBTOTAL', 420], ['4,000.00', 575, true]], [['GST @ 5%', 420], ['200.00', 575, true]], [['TOTAL', 420], ['4,200.00', 575, true]]],
});

/** Looks like an invoice, and isn't one yet. */
export const orderPdf = () => invoicePdf({
  top: [[['ELECTRO-WIND SUPPLY INC', 40, false, 13]], [['Order Confirmation', 40]], [['Your Order # 700160 (placed on August 24, 2026)', 40]]],
  cols: PARTS, rows: [['W18-HGP', 'WIRE 18AWG HOOK-UP', '4', '12.00', '48.00'], ['LUG-6', 'LUG 6AWG', '20', '1.10', '22.00']], bottom: [],
});

/** A wholesaler's download: one sheet per invoice, the labels to the right, items from row 18, no supplier name and no total. */
const cell = (v) => (v == null ? null : { v });
export const invoiceSheet = ({ number, date, po, lines }) => {
  const rows = Array.from({ length: 17 }, () => ({ cells: [] }));
  rows[1] = { cells: [null, null, null, null, cell('Invoice Number'), cell(number)] };
  rows[3] = { cells: [null, null, null, null, cell('PO'), cell(po)] };
  rows[5] = { cells: [null, null, null, null, cell('Invoice Date'), cell(date)] };
  rows[16] = { cells: [null, cell('Part Number'), cell('Description'), null, cell('Quantity'), cell('Unit Price'), cell('Unit'), null, cell('Total')] };
  for (const [part, words, qty, price, unit, total] of lines) rows.push({ cells: [null, cell(part), cell(words), null, cell(qty), cell(price), cell(unit), null, cell(total)] });
  return { name: number, rows };
};
export const yearWorkbook = () => buildXlsx({ sheets: [
  invoiceSheet({ number: 'WP 0100945', date: '2026-02-20', po: 'J-2002', lines: [['IPX-BX15', 'BOX WEATHERPROOF', 4, 3.25, 'E', 13], ['NMD-12-2', 'WIRE NMD90 12/2', 150, 812.5, 'M', 121.88], ['LUG-250', 'LUG 250MCM', 0, 5, 'E', 0]] }),
  invoiceSheet({ number: 'WP 0100999', date: '2026-03-08', po: 'SHOP', lines: [['LB10', '1 IN PVC LB', 10, 412, 'C', 41.2]] }),
  invoiceSheet({ number: 'WP 0101044', date: '2026-04-02', po: 'SHOP', lines: [['CBL-1C', 'CABLE 1C', 25, 28043.36, 'KM', 701.08]] }),
] });
/** A list with an invoice number on every row: two invoices from one supplier. */
export const listCsv = () => ['Invoice Number,Invoice Date,Supplier,Part Number,Description,Qty,UOM,Unit Price,Line Total',
  'ANX-9001,2026-05-01,Anixter,CAT6-BLU,CAT6 CABLE BLUE,2,BX,180.00,360.00', 'ANX-9001,2026-05-01,Anixter,JACK-WH,CAT6 JACK WHITE,10,EA,6.45,64.50', 'ANX-9002,2026-05-09,Anixter,PLATE-2,WALL PLATE 2 PORT,5,EA,2.10,10.50'].join('\n');
