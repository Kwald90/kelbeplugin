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

// ---- headings in two languages, four rows high; and bold made by printing twice -----------------------

const at = (y, ...cells) => cells.map(([s, x, right]) => ({ s, x, y, right, size: 7 }));
const BILINGUAL = (y) => [
  ...at(y, ['NO. LIGNE DU', 20], ["NUMÉRO DE PIÈCE D'ARTICLE", 118], ['QUANTITÉ - QUANTITY', 298], ['PRIX UNITAIRE/', 450], ['MONTANT', 543]),
  ...at(y + 10, ['NO. BON DE', 20], ['ITEM PART NUMBER /', 135], ['COMMANDÉE', 255], ['EXPÉDIÉ', 322], ['EN RUPTURE DE', 374], ['UNIT PRICE /', 455], ['EXTENDED AMT', 531]),
  ...at(y + 20, ['COMMANDE', 42], ["DESCRIPTION DE L'OBJET", 126], ['ORDERED', 260], ['SHIPPED', 322], ['STOCK B/O', 380], ['UNITÉ DE MESURE/', 441]),
  ...at(y + 30, ['P.O LINE', 45], ['ITEM DESCRIPTION', 139], ['UOM', 471]),
];
const bilingualItem = (y, [no, part, qty, price, amount], under) => [
  ...at(y, [no, 16], [part, 86], [qty, 289, true], [qty, 349, true], ['0', 405, true], [price, 509, true], [amount, 575, true], ['T', 593]),
  ...under.flatMap((s, i) => at(y + 10 + i * 10, [s, 91])),
];
const bilingualTop = (number, title = 'INVOICE') => [
  ...at(30, [title, 500]), ...at(40, ['INVOICE #', 365], ['INVOICE DATE', 445]), ...at(52, [number, 365], ['03/14/2026', 445]),
  ...at(70, ['Anixter Canada', 68], ['PURCHASE ORDER #', 435]), ...at(82, ['J-4410 SHED', 435]), ...at(100, ['SOLD TO', 68]), ...at(110, ['SAMPLE ELECTRIC LTD', 68]),
  ...at(130, ['NO DU CLIENT - CUSTOMER #', 18], ['NO. DE PROJET -', 140], ['TERMES - PMT TERMS', 239], ['NO DE LIC T.V.Q. - PROV.ST.LIC.NO', 406]), ...at(134, ['CUSTOMER PROJECT #', 132]), ...at(147, ['100200', 16], ['NET EONM', 226], ['000000-0', 326]),
];
/** The number on top, its description under it, the reel as an item and again as a charge after the sales total. */
export const bilingualPdf = (number = '700100200') => pdfFromPages([
  [...bilingualTop(number), ...BILINGUAL(200),
    ...bilingualItem(246, ['00001', 'IO-700A0BC1-01', '1000', '$950.5000/KM', '$950.50'], ['51020304', 'THHN 10 SOL CU GY 1000C', '--', '--', 'US STOCK']),
    ...bilingualItem(320, ['00002', 'ZX-8841', '4', '$12.2500/EA', '$49.00'], ['ZX-8841', 'GROUND CLAMP BRONZE', '1/2 TO 1 IN ROD', '--', 'STOCK ANYTOWN']),
    ...at(700, ['Page 1 of 2', 287])],
  [...bilingualTop(number), ...BILINGUAL(200),
    ...bilingualItem(246, ['00003', '7ZZ-0603', '200', '$3.1000/MT', '$620.00'], ['6-3C CABLE STR AL', '90C 600V BLK', '"A LONG SPECIFICATION THAT', 'SAYS IT ALL AGAIN"']),
    ...bilingualItem(300, ['00004', '99RL-3030', '2', '$75.0000/EA', '$150.00'], ['30" REEL DEPOSIT', '--']),
    ...at(400, ['MONTANT DES VENTES - SALES TOTAL', 351], ['$1,619.50', 589, true]), ...at(410, ['TOURETS - REEL CHARGES', 351], ['$150.00', 589, true]),
    ...at(430, ['PST/TVP - QST/TVH: 1619.50 7.0 %', 351], ['$113.37', 589, true]), ...at(440, ['GST/TPS - HST/TVH: 1769.50 5.0 %', 351], ['$88.48', 589, true]),
    ...at(470, ['MONTANT DE LA FACTURE - TOTAL DUE', 351], ['$1,971.35', 589, true])],
]);
/** Two reels sent back: a credit with nothing bought on it. */
export const reelCreditPdf = () => pdfFromPages([[...bilingualTop('700100311', 'CREDIT MEMO'), ...BILINGUAL(200),
  ...at(246, ['99999', 16], ['N/A', 86], ['1', 349, true], ['($150.0000/)', 503, true], ['($150.00)', 575, true]), ...at(256, ['REEL/CUT', 91]),
  ...at(290, ['Tourets / Autre - Reel / Other', 351], ['($150.00)', 589, true]), ...at(310, ['PST/TVP - QST/TVH:', 351], ['$0.00', 589, true]), ...at(320, ['GST/TPS - HST/TVH:', 351], ['($7.50)', 589, true]),
  ...at(350, ['Montant Total Du Crédit/Total Credited', 351], ['($157.50)', 589, true])]]);

const twice = (items) => [...items, ...items];
const makerItem = (y, [qty, maker, no, back, shipped, price, per, amount], ...under) => [
  ...at(y, [qty, 78, true], [maker, 82], [no, 121], [back, 355, true], [shipped, 405, true], [price, 466, true], [per, 474], [amount, 595, true]), ...under.flatMap((s, i) => at(y + 12 + i * 12, [s, 85]))];
/** The maker's letters after the quantity, the last item in bold printed twice, a notice under it, totals mixed into the small print. */
export const boldTwicePdf = () => pdfFromPages([[
  ...at(30, ['INVOICE NUMBER', 460]), ...at(40, ['ZZ 0400123', 457]), ...at(42, ['EECOL ELECTRIC CORP.', 61]), ...at(50, ['YOUR PURCHASE ORDER NUMBER', 434]), ...at(60, ['J-4411', 439]),
  ...at(72, ['INVOICE DATE', 395], ['SHIPPING DATE', 463]), ...at(82, ['03/14/26', 399], ['03/14/26', 469]),
  ...at(200, ['QTY. ORDERED', 17], ['DESCRIPTION', 159], ['BACK ORDERED', 305], ['SHIPPED', 372], ['UNIT PRICE', 415], ['PER', 471], ['DISCOUNT', 495], ['EXTENSION', 555]),
  ...makerItem(220, ['20', 'QQA', 'RIG COND 1-1/2', '0', '20', '940.10', 'C', '188.02'], 'GALV RIGID CONDUIT'),
  ...makerItem(250, ['5', 'QQB', '4410', '2', '3', '10.00', 'E', '30.00'], '(88123) 1" PVC BUSHING', 'NON-CANCELLABLE/NON-RETURNABLE'),
  ...makerItem(290, ['6', 'QQC', 'ZB9-2', '6', '0', '15.02', 'E', '0.00'], 'NOT SHIPPED YET'),
  ...twice(makerItem(320, ['40', 'QQD', 'M9X312', '0', '40', '11.50', 'E', '460.00'], 'BUSBAR 3P 12', 'DUE TO A POTENTIAL CANADA POST STRIKE, PLEASE MAKE', 'ARRANGEMENTS TO GET INVOICES & STATEMENTS SENT OUT')),
  ...at(690, ['TOTAL GOODS INCLUDING PST', 20], ['$725.48', 191]), ...at(700, ['TERMS FOR PROMPT PAYMENT', 20], ['2% 10TH FOLLOW NET30', 150]),
  ...twice(at(695, ['Unless there are different or additional terms and', 275], ['TOTAL GOODS', 470])), ...at(695, ['678.02', 590, true]),
  ...twice(at(711, ['PAY BEFORE', 42], ['REMIT ONLY', 126], ['SAVE', 219], ['Buyer agrees that', 275], ['GST/HST', 465])), ...at(711, ['33.90', 590, true]),
  ...at(723, ['04/10/26', 37], ['745.82', 116], ['13.56', 208], ["will be governed by the supplier's terms", 275]), ...twice(at(727, ['PST', 477])), ...at(727, ['47.46', 590, true]),
  ...twice(at(749, ['Please contact the Seller', 20], ['INVOICE TOTAL', 400])), ...at(749, ['759.38', 590, true]),
]]);
/** The maker's letters in a column of their own on every line, a box of stars under one and a notice under the other. */
export const makerApartPdf = () => pdfFromPages([[
  ...at(30, ['INVOICE NUMBER', 460]), ...at(40, ['ZZ 0400124', 457]), ...at(42, ['EECOL ELECTRIC CORP.', 61]),
  ...at(72, ['INVOICE DATE', 395]), ...at(82, ['03/15/26', 399]),
  ...at(200, ['QTY. ORDERED', 17], ['DESCRIPTION', 159], ['BACK ORDERED', 305], ['SHIPPED', 372], ['UNIT PRICE', 415], ['PER', 471], ['DISCOUNT', 495], ['EXTENSION', 555]),
  ...[[220, '2', '40-120', '13.00', '26.00', ['WIRE CONN GRY 100/CTN', '*'.repeat(30), 'DO NOT BREAK APART TABS', '*'.repeat(30)]], [290, '10', '40-121', '13.97', '139.70', ['WIRE CONN BLU 100/CTN', 'DUE TO A POTENTIAL CANADA POST STRIKE, PLEASE MAKE']]]
    .flatMap(([y, qty, no, price, amount, under]) => [...at(y, [qty, 74, true], ['QQI', 96], [no, 128], ['0', 355, true], [qty, 405, true], [`${price} E`, 482, true], [amount, 595, true]), ...under.flatMap((x, i) => at(y + 12 + i * 12, [x, 100]))]),
  ...at(695, ['TOTAL GOODS', 470], ['165.70', 590, true]), ...at(711, ['GST/HST', 465], ['8.29', 590, true]), ...at(727, ['PST', 477], ['11.60', 590, true]), ...at(749, ['INVOICE TOTAL', 400], ['185.59', 590, true]),
]]);
/** A year saved as one PDF: `n` invoices of one page each. */
export const yearPdf = (n) => pdfFromPages(Array.from({ length: n }, (_, i) => invoicePages(usInvoice({ number: String(7200001 + i), rows: [['PLC-CPU-1', 'CONTROLLER CPU 8 IN 6 OUT', '1', '52.50', '52.50']] }))).flat());
/** A sheet per invoice as the wholesaler exports it: a box about paying early stands left of the totals, net prices keep more decimals than were charged, a fee has no quantity. */
const boxedSheet = ({ number, lines, goods, gst, pst, total }) => ({ name: number, rows: [
  ['EECOL ELECTRIC ULC', null, null, null, null, 'INVOICE NUMBER'], [null, null, null, null, null, number], [null, null, null, null, null, 'INVOICE DATE'], [null, null, null, null, null, '2026-03-14'],
  ['QTY.ORDERED', 'PART NUMBER', 'DESCRIPTION', 'BACK ORDERED', 'SHIPPED', 'UNIT PRICE', 'PER', 'DISCOUNT', 'EXTENSION', 'ALT. PART NUMBER', 'UPC CODE', 'COMMENT'], ...lines,
  ['PAY BEFORE', 'REMIT ONLY', 'SAVE', 'CLAIMS AGAINST THIS INVOICE', null, null, null, 'TOTAL GOODS', goods], ['04/10/26', 160.5, 2.92, 'MUST BE MADE WITHIN 30 DAYS.', null, null, null, 'GST', gst],
  ['APPLICABLE TO CURRENT ACCOUNTS ONLY', null, null, null, null, null, null, 'PST', pst], [null, null, null, 'ON ALL GOODS AS ORDERED.', null, null, null, 'INVOICE TOTAL', total],
].map((r) => ({ cells: r.map(cell) })) });
export const boxedWorkbook = () => buildXlsx({ sheets: [
  boxedSheet({ number: 'ZZ 0400300', goods: 145.94, gst: 7.3, pst: 10.22, total: 163.46, lines: [[10, 'QQE RX-7', 'RELAY 120V', 0, 10, 13.01252, 'E', '46.67 %', 130.1, null, '100200300400'], [24, 'QQF EN-3', 'BATTERY C', 0, 24, 0.6, 'E', null, 14.399999999999999], [null, null, 'E.H.C. FOR QQF EN-3', null, null, 0.06, null, null, 1.44]] }),
  // The same invoice as boldTwicePdf, with a total that leaves something out.
  boxedSheet({ number: 'ZZ 0400123', goods: 678.02, gst: 33.9, pst: 47.46, total: 751.38, lines: [[20, 'QQA RIG COND 1-1/2', 'GALV RIGID CONDUIT', 0, 20, 940.1, 'C', null, 188.02], [5, 'QQB 4410', '1" PVC BUSHING', 2, 3, 10, 'E', null, 30], [40, 'QQD M9X312', 'BUSBAR 3P 12', 0, 40, 11.5, 'E', null, 460]] }),
] });
