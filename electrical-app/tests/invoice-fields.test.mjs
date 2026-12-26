import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelOf } from '../js/lib/invoice-fields.js';
import { readDocument, roleOf } from '../js/lib/invoice-table.js';

test('labels and headings printed in English and French together are read', () => {
  assert.equal(labelOf('INVOICE NO / NO DE FACTURE').field, 'number');
  assert.equal(labelOf('CUSTOMER P.O. / NO DE COMMANDE DU CLIENT').field, 'po');
  assert.equal(labelOf('INVOICE NO / DATE DE FACTURE'), null); // they disagree
  assert.equal(roleOf('UNIT PRICE / PRIX UNITAIRE'), 'price');
  assert.equal(roleOf('UOM / UNITÉ DE MESURE'), 'uom');
  assert.equal(roleOf('Qty / Price'), null);
  const X = [40, 85, 250, 300, 340, 400, 440, 520, 580];
  const R = (y, o) => ({ y, cells: Object.entries(o).map(([c, s]) => ({ s, x: X[c - 1], x2: X[c - 1] + Math.min(s.length * 4.6, X[c] - X[c - 1] - 4 || 80) })) });
  const d = readDocument({ rows: [
    R(20, { 1: 'NORTHERN CABLE INC.' }), R(40, { 1: 'INVOICE NO / NO DE FACTURE', 5: 'INVOICE DATE / DATE DE FACTURE' }), R(52, { 1: '766000001', 5: '02/16/2024' }),
    R(64, { 1: 'ORDER NO', 5: 'CUSTOMER P.O. / NO DE COMMANDE DU CLIENT' }), R(76, { 1: '123-456789', 5: 'BARN' }),
    R(120, { 1: 'NO', 2: 'DESCRIPTION', 3: 'ORDERED / COMMANDÉE', 5: 'SHIPPED / EXPÉDIÉE', 7: 'UNIT PRICE / PRIX UNITAIRE', 8: 'AMOUNT / MONTANT' }),
    R(140, { 1: '00001', 2: '7XX-0303AJ', 3: '25', 5: '25', 7: '$28043.36/KM', 8: '$701.08' }), R(150, { 2: '3-3C TECK 90 BC 1KV XLPE' }), R(160, { 2: 'NO DU CLIENT: --' }),
    R(180, { 1: '00002', 2: 'CMP-125A162', 3: '2', 5: '2', 7: '$34.94/EA', 8: '$69.88' }), R(190, { 2: 'ALUM TECK CONNECTOR' }),
    R(230, { 7: 'SUBTOTAL / SOUS-TOTAL', 8: '$770.96' }), R(240, { 7: 'GST / TPS', 8: '$38.55' }), R(250, { 7: 'TOTAL EN DOLLARS CANADIENS', 8: '$809.51' }),
  ] });
  assert.deepEqual([d.number, d.date, d.po, d.totalCents, d.addsUp], ['766000001', '2024-02-16', 'BARN', 80951, true]);
  // Priced per kilometre: 25 metres of cable.
  assert.deepEqual(d.lines.map((l) => [l.partNo, l.description, l.qty, l.uom, l.per, l.amountCents, l.checked]), [['7XX-0303AJ', '3-3C TECK 90 BC 1KV XLPE', 25, 'M', 1000, 70108, true], ['CMP-125A162', 'ALUM TECK CONNECTOR', 2, null, 1, 6988, true]]);
});
