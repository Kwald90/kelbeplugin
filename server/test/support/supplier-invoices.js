// Made-up invoices in the ways different wholesalers lay them out. None of these is a real supplier's
// template: the names are only there so supplier detection has something to find, and every number,
// person, part number and address is invented. Each entry says what a correct reading is.
import { invoicePdf, pdfFromPages } from './pdf.js';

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
