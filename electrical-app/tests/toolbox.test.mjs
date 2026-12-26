// The toolbox without a browser (js/lib/toolbox.js): signing tools out and in, where they are, warranties,
// a pasted list, a rating plate, and the tool on an invoice line. Every tool and serial here is made up.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../js/lib/toolbox.js';

const names = { jobName: (id) => ({ dairy: 'J-1001 · Dairy barn' })[id] || '', personName: (id) => ({ sam: 'Sam' })[id] || '' };
const at = '2026-12-10T15:00:00.000Z';
const drill = { id: 't1', name: 'Hammer drill', make: 'Milwaukee', model: '2904-20', serial: 'K42AD2210', status: 'in' };

describe('where a tool is', () => {
  test('out to a job and a person, and back', () => {
    const o = T.moveTool(drill, 'out', { jobId: 'dairy', holderId: 'sam', holderName: 'Sam', dueBack: '2026-12-12', note: ' loft ', at, by: 'sam', byName: 'Sam' });
    assert.deepEqual(o.patch, { status: 'out', jobId: 'dairy', holderId: 'sam', holderName: 'Sam', outAt: at, dueBack: '2026-12-12', placeNote: 'loft' });
    assert.deepEqual([o.move.toolId, o.move.kind, o.move.jobId, o.move.byName], ['t1', 'out', 'dairy', 'Sam']);
    const out = { ...drill, ...o.patch };
    assert.equal(T.whereIs(out, names), 'J-1001 · Dairy barn · Sam');
    assert.ok(T.isOverdue(out, '2026-12-13') && !T.isOverdue(out, '2026-12-12'));
    const lost = { ...out, ...T.moveTool(out, 'lost', { at }).patch };
    assert.equal(T.whereIs(lost, names), 'Missing, last at J-1001 · Dairy barn · Sam');
    const found = T.moveTool(lost, 'found', { at });
    assert.deepEqual([found.patch.status, found.patch.jobId, found.move.fromJobId], ['in', null, 'dairy']);
    assert.throws(() => T.moveTool(drill, 'out', { at }), /job or a person/);
    assert.throws(() => T.moveTool(drill, 'eat', { at }));
  });
  test('what can be done next, and who may sell a tool', () => {
    assert.deepEqual(T.toolActions(drill, { manager: false }), ['out', 'repair', 'lost']);
    assert.deepEqual(T.toolActions({ status: 'out' }), ['in', 'out', 'repair', 'lost', 'sold']);
    assert.deepEqual(T.toolActions({ status: 'sold' }, { manager: false }), []);
  });
  test('grouped by job, then people, then the shop', () => {
    const g = T.byPlace([drill, { ...drill, id: 'a', status: 'out', jobId: 'dairy' }, { ...drill, id: 'b', status: 'out', holderId: 'sam' }, { ...drill, id: 'c', status: 'repair' }], names);
    assert.deepEqual(g.map((x) => [x.name, x.tools.length]), [['J-1001 · Dairy barn', 1], ['With Sam', 1], ['At repair', 1], ['In the shop', 1]]);
  });
  test('found by anything on it, dashes or not', () => {
    for (const q of ['k42ad', 'milwaukee drill', '290420', 'in the shop']) assert.ok(T.toolMatches(drill, q, names), q);
    assert.ok(!T.toolMatches(drill, 'ladder', names));
    assert.equal(T.toolByCode('k42-ad-2210', [drill])?.id, 't1');
    assert.equal(T.toolByCode(`https://app.example.com/${T.toolPath('t1')}`, [drill])?.id, 't1');
    assert.equal(T.toolByCode('zz', [drill]), null);
    assert.equal(T.sameSerial('K42AD2210 ', [drill])?.id, 't1');
    assert.equal(T.sameSerial('K42AD2210', [drill], 't1'), null);
  });
});

describe('warranties', () => {
  test('running, nearly over, over, and none', () => {
    const on = (d) => T.warranty({ warrantyEnd: d }, '2026-12-10');
    assert.deepEqual([on('2027-12-10').state, on('2027-01-09').state, on('2026-12-10').state, on('2026-12-09').state, on(null).state], ['ok', 'soon', 'soon', 'over', 'none']);
    assert.equal(T.yearsOn('2024-02-29', 5), '2029-02-28');
    assert.equal(T.yearsOn('2026-12-10', 3), '2029-12-10');
    assert.equal(T.yearsOn('', 3), '');
  });
  test('what wants attention', () => {
    const a = T.toolAlerts([{ status: 'out', dueBack: '2026-12-01' }, { status: 'sold', warrantyEnd: '2026-12-12' }, { status: 'in', warrantyEnd: '2026-12-12' }, { status: 'lost' }], '2026-12-10');
    assert.deepEqual([a.overdue.length, a.warranty.length, a.lost.length], [1, 1, 1]);
  });
});

describe('adding tools', () => {
  test('a list out of the phone’s notes', () => {
    const list = T.readToolList(`Van:
- Milwaukee impact driver 2953-20 SN J47AD2154
• DeWalt grinder DCG413, S/N: 883120-44
3) 24' extension ladder
Shop:
☐ Fluke 117
Makita, track saw, SP6000J1, 0044871K
[x] Laser level

Knipex pliers`.replace('☐ ', ''));
    assert.deepEqual(list.map((t) => [t.name, t.make, t.model, t.serial, t.category, t.home]), [
      ['Impact driver', 'Milwaukee', '2953-20', 'J47AD2154', 'Power tools', 'Van'],
      ['Grinder', 'DeWalt', 'DCG413', '883120-44', 'Power tools', 'Van'],
      ["24' extension ladder", '', '', '', 'Ladders and scaffold', 'Van'],
      ['117', 'Fluke', '', '', 'Other', 'Shop'],
      ['Track saw', 'Makita', 'SP6000J1', '0044871K', 'Power tools', 'Shop'],
      ['Laser level', '', '', '', 'Lasers and levels', 'Shop'],
      ['Pliers', 'Knipex', '', '', 'Hand tools', 'Shop'],
    ]);
    assert.deepEqual(T.readToolList('\n \n'), []);
  });
  test('a rating plate: the serial by its word, by its barcode, and never the voltage or the model', () => {
    const plate = T.readToolLabel({ lines: ['MILWAUKEE TOOL', 'CAT. NO. 2904-20', '18 V DC  0-1800 RPM', 'SER. K42 AD 2210345', 'MADE 2026-04'], codes: [] });
    assert.deepEqual([plate.serial, plate.model, plate.make], ['K42 AD 2210345', '2904-20', 'Milwaukee']);
    const code = T.readToolLabel({ lines: ['DEWALT', 'TYPE 11', 'MODEL DCD999'], codes: [{ value: '885911234567', format: 'upc_a' }, { value: '2026 14 883120', format: 'code_128' }, { value: '88312044A', format: 'code_128' }] });
    assert.deepEqual([code.serial, code.model, code.upc], ['88312044A', 'DCD999', '885911234567']);
    const next = T.readToolLabel({ lines: ['Serial No.', '0099887K', 'Input 120V 60Hz'] });
    assert.equal(next.serial, '0099887K');
    assert.deepEqual(T.readToolLabel({ lines: ['120V 60HZ 15A', 'IP54'] }).serials, []);
    assert.equal(T.readToolLabel({}).serial, '');
  });
  test('from an invoice line, with the proof of purchase', () => {
    const t = T.toolFromLine({ description: '2904-20 · Milwaukee hammer drill', partNo: '2904-20', qty: 2, amountCents: 39800 }, { bill: { id: 'b1', number: 'X-9', date: '2026-11-02' }, vendorId: 'v1' });
    assert.deepEqual([t.name, t.make, t.model, t.priceCents, t.billId, t.invoiceNumber, t.category], ['Milwaukee hammer drill', 'Milwaukee', '2904-20', 19900, 'b1', 'X-9', 'Power tools']);
  });
  test('the insurance list: worth and rows, without prices for the crew', () => {
    const list = [{ ...drill, priceCents: 19900 }, { status: 'sold', priceCents: 5000 }, { priceCents: null }];
    assert.equal(T.toolsWorth(list), 19900);
    assert.equal(T.toolCsvRow(list[0], names).length, T.TOOL_CSV.length);
    assert.equal(T.toolCsvRow(list[0], { ...names, money: false })[9], '');
  });
});
