// Printing (js/lib/print-copy.js), the project cost report (js/lib/parts-report.js), and light colours on paper.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { printWith } from '../js/lib/print-copy.js';
import { byPeriod, isLabour, reportData } from '../js/lib/parts-report.js';

const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15', platform: 'iPhone', maxTouchPoints: 5 };
const IPAD = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 };
const MAC = { ...IPAD, maxTouchPoints: 0 };
const ANDROID = { userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/140', platform: 'Linux armv8l', maxTouchPoints: 5 };

describe('printing a copy', () => {
  const was = {};
  let on, log;
  const fire = (type) => { for (const f of [...(on.get(type) || [])]) f({ type }); };
  const be = (navigator) => Object.defineProperty(globalThis, 'navigator', { value: navigator, configurable: true, writable: true });
  const copy = (name) => () => { log.push(`on ${name}`); return () => log.push(`off ${name}`); };
  const wait = () => new Promise((r) => setTimeout(r, 15));
  beforeEach(() => {
    on = new Map(); log = [];
    for (const k of ['addEventListener', 'removeEventListener', 'window', 'navigator']) was[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    globalThis.addEventListener = (t, f) => { if (!on.has(t)) on.set(t, new Set()); on.get(t).add(f); };
    globalThis.removeEventListener = (t, f) => on.get(t)?.delete(f);
    globalThis.window = { print: () => log.push('print') };
  });
  afterEach(() => {
    fire('pointerdown');
    for (const [k, d] of Object.entries(was)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  });

  for (const [name, nav] of Object.entries({ iPhone: IPHONE, iPad: IPAD, Android: ANDROID })) {
    test(`${name}: the copy stays through 'afterprint' and goes at the next tap`, async () => {
      be(nav);
      printWith(copy('a'), 0);
      await wait(); fire('afterprint'); await wait();
      assert.deepEqual(log, ['on a', 'print']);
      fire('pointerdown'); fire('pointerdown');
      assert.deepEqual(log, ['on a', 'print', 'off a']);
    });
  }
  test('a computer: the copy goes when printing ends', async () => {
    be(MAC);
    printWith(copy('a'), 0);
    await wait(); fire('afterprint');
    assert.deepEqual(log, ['on a', 'print', 'off a']);
    assert.ok([...on.values()].every((s) => !s.size), 'nothing is left listening');
  });
  test('printing again takes the first copy away before the second goes on', async () => {
    be(IPHONE);
    printWith(copy('a'), 0); await wait();
    printWith(copy('b'), 0); await wait();
    assert.deepEqual(log, ['on a', 'print', 'off a', 'on b', 'print']);
  });
  test('no screen takes its print copy away on a timer of its own', () => {
    for (const dir of ['../js/modules/', '../js/lib/']) for (const f of readdirSync(new URL(dir, import.meta.url)).filter((x) => x.endsWith('.js') && !['native.js', 'print-copy.js'].includes(x))) {
      assert.doesNotMatch(readFileSync(new URL(dir + f, import.meta.url), 'utf8'), /'afterprint'|window\.print\(\);\s*setTimeout/, f);
    }
  });
});

describe('the project cost report', () => {
  const part = (name, costCents, o = {}) => ({ key: name, name, partNo: null, qty: 1, unit: 'each', costCents, ...o });
  test('labour and travel are told from parts by their words', () => {
    for (const p of [{ name: 'Electrical Labour - Sam' }, { name: 'Labor' }, { name: 'Services - Sam and Pat' }, { name: 'Sam, Pat', partNo: 'Travel- Sam, Pat' }, { name: 'Mileage' }]) assert.equal(isLabour(p), true, p.name);
    for (const p of [{ name: 'SERVICE ENTRANCE CAP 2"' }, { name: 'TRAVELLER WIRE 14-3' }, { name: 'SERVICES POST KIT' }, { name: 'BREAKER', partNo: 'LAB-100' }, { name: '' }, null]) assert.equal(isLabour(p), false, p?.name);
  });
  test('the rows add up to the totals, with a row for lines that are no part', () => {
    const d = { parts: [part('WIRE', 10000), part('Electrical Labour - Sam', 4000), part('BOX', 500)], shelf: [part('CLIP', 300)], other: [{ name: 'Freight', cents: 700, bill: {} }], bills: [], suppliers: [],
      dated: [{ date: '2026-02-03', cents: 9000 }, { date: '2025-11-30', cents: 6000 }, { date: '2026-02-20', cents: -200 }, { date: '', cents: 1 }],
      totals: { materialCents: 14450, otherCents: 700, shelfCents: 300, taxCents: 1800, taxes: { GST: 750, RST: 1050, PST: 0 }, totalCents: 17250 } };
    const r = reportData(d);
    assert.deepEqual([r.materialCents, r.labourCents, r.restCents], [10450, 4000, -50]);
    assert.equal(r.materialCents + r.labourCents + r.shelfCents + r.otherCents, r.beforeTaxCents);
    assert.equal(r.beforeTaxCents + r.taxes.reduce((s, [, c]) => s + c, 0), r.totalCents);
    assert.deepEqual([r.from, r.to], ['2025-11-30', '2026-02-20']);
    assert.deepEqual(r.periods, [{ key: '2025-11', cents: 6000 }, { key: '2025-12', cents: 0 }, { key: '2026-01', cents: 0 }, { key: '2026-02', cents: 8800 }]);
  });
  test('a job of more than two years is by year', () => {
    assert.deepEqual(byPeriod([]), []);
    const dated = Array.from({ length: 30 }, (_, i) => ({ date: `${2023 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-10`, cents: 100 }));
    assert.deepEqual(byPeriod(dated), [{ key: '2023', cents: 1200 }, { key: '2024', cents: 1200 }, { key: '2025', cents: 600 }]);
  });
});

test('the dark colours are for screens only, so paper is never near-white on white', () => {
  const css = readFileSync(new URL('../css/tokens.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.equal((css.match(/color-scheme: dark;/g) || []).length, 2);
  for (const block of css.split(/^@media /m).slice(1)) assert.match(block, /^screen\b/);
  assert.doesNotMatch(css.split('@media')[0], /data-theme="dark"/);
  assert.equal((css.match(/:not\(\.is-printing\)/g) || []).length, 2, 'the iPhone app prints through .is-printing');
});
