// How people use the app: what is taken out before anything is sent, the screen names, and the visit reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { KINDS, SCREENS, cleanBatch, cleanText, reach, savedText, screenKey, screenName, visitReport, visitsOf } from '../js/lib/usage.js';

const at = (min, s = 0) => new Date(Date.UTC(2026, 0, 5, 12, min, s)).toISOString();
const ev = (min, kind, screen, detail, s = 0) => ({ at: at(min, s), kind, screen, detail });
const visit = (to, extra = {}) => ({ id: 'v1', startedAt: at(0), lastAt: at(to), device: 'computer', can: ['parts', 'jobs', 'bending'], ...extra });

test('names, numbers, files, addresses and quoted words are taken out', () => {
  assert.equal(cleanText('Make the invoice, $1,234.56'), 'Make the invoice, …');
  assert.equal(cleanText("Couldn't read barn-quote.pdf: the file is damaged"), "Couldn't read …: the file is damaged");
  assert.equal(cleanText('Emailed to pat@example.ca'), 'Emailed to …');
  assert.equal(cleanText('“Smith barn” isn’t on this count sheet'), '… isn’t on this count sheet');
  assert.equal(cleanText('Prairie Dairy is over its credit limit ($5,000 owed)'), '… is over its credit limit … owed)');
  assert.equal(cleanText('Pick a job for Prairie Dairy first'), 'Pick a job for … first');
  assert.equal(cleanText('Connect QuickBooks first'), 'Connect QuickBooks first');
  assert.equal(cleanText('Add to estimate'), 'Add to estimate');
  assert.equal(cleanText('J-1001'), null);
  assert.equal(cleanText(''), null);
  assert.ok(cleanText('word '.repeat(100)).length <= 120);
});

test('a screen is kept without the record on it', () => {
  assert.equal(screenKey('parts', ['prices']), 'parts/prices');
  assert.equal(screenKey('parts', ['item', 'conduit']), 'parts/item/one');
  assert.equal(screenKey('jobs', ['3f2a9c11-0000-4000-8000-000000000000'], { tab: 'costs' }), 'jobs/one:costs');
  assert.equal(screenKey('files', [], { tab: 'Smith barn' }), 'files');
  assert.equal(screenKey('<b>'), null);
  assert.equal(screenName('parts/prices'), 'Parts & prices, prices');
  assert.equal(screenName('jobs/one:costs'), 'Jobs, one record, costs');
});

test('every screen in the app has a name', () => {
  const dir = new URL('../js/modules/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const id = /export default \{\s*(?:\/\*.*?\*\/\s*)?id: '([a-z]+)'/s.exec(readFileSync(new URL(f, dir), 'utf8'))?.[1];
    if (id) assert.ok(SCREENS[id], `${f}: ${id}`);
  }
});

test('a batch is cleaned again: unknown kinds, bad screens and numbers do not get through', () => {
  const b = cleanBatch({ visit: 'x', device: 'fridge', can: ['parts', 'nope', 'parts'], events: [
    { n: 0, k: 'open', s: 'parts/prices', ago: 5 }, { n: 1, k: 'open', s: 'Smith Barn' }, { n: 2, k: 'spy', s: 'parts' }, { n: 3, k: 'error', s: 'parts', d: 'No room for Pat Smith at 12 Main St', ago: -4 }, { n: 99999, k: 'away' }] });
  assert.deepEqual(b.can, ['parts']);
  assert.equal(b.device, 'computer');
  assert.deepEqual(b.events, [{ n: 0, ago: 5, k: 'open', s: 'parts/prices', d: null }, { n: 3, ago: 0, k: 'error', s: 'parts', d: 'No room for … at …' }]);
  assert.equal(cleanBatch({ events: [{ n: 1, k: 'spy' }] }), null);
  assert.equal(cleanBatch({}), null);
  assert.equal(new Set(KINDS).size, KINDS.length);
});

test('time counts only with the window in front, and at most 10 minutes between signs of life', () => {
  const r = visitReport(visit(60), [ev(0, 'open', 'parts/prices'), ev(1, 'press', 'parts/prices', 'CSV'), ev(2, 'away'), ev(20, 'back'), ev(21, 'open', 'jobs')]);
  assert.equal(r.screens.find((s) => s.screen === 'parts/prices').ms, 3 * 60_000);
  assert.equal(r.screens.find((s) => s.screen === 'jobs').ms, 10 * 60_000);
  assert.equal(r.activeMs, 13 * 60_000);
  assert.deepEqual(r.steps.map((s) => s.type), ['open', 'press', 'open']);
});

test('the places people get stuck', () => {
  const r = visitReport(visit(40), [
    ev(0, 'open', 'parts'), ev(1, 'error', 'parts', 'That didn’t save'), ev(2, 'error', 'parts', 'That didn’t save'), ev(3, 'blocked', 'billing', 'role'),
    ev(4, 'open', 'bending'), ev(4, 'rage', 'bending', 'Save bend', 30), ev(5, 'nothing', 'bending'), ev(6, 'crash', 'bending'), ev(7, 'open', 'jobs'), ev(14, 'open', 'parts')]);
  assert.deepEqual(r.stuck.map((s) => [s.kind, s.times]), [['error', 2], ['blocked', 1], ['rage', 1], ['nothing', 1], ['crash', 1], ['long', 1], ['long', 1]]);
  assert.match(r.stuck[1].text, /role/);
  assert.match(r.stuck[5].text, /^7 minutes/);
});

test('going back and forth is only a sign when nothing was saved', () => {
  const hops = [0, 1, 2, 3].flatMap((i) => [ev(0, 'open', 'parts/invoice', null, i * 20), ev(0, 'open', 'parts/invoices', null, i * 20 + 10)]).map((e) => e);
  assert.ok(visitReport(visit(2), hops).stuck.some((s) => s.kind === 'circles'));
  const saves = [0, 1, 2, 3].map((i) => ({ at: at(0, i * 20 + 5), action: 'supplier_mail.filed', collection: 'bills', summary: 'Supplier invoice filed' }));
  const r = visitReport(visit(2), hops, saves);
  assert.ok(!r.stuck.some((s) => s.kind === 'circles'));
  assert.equal(r.saves, 4);
});

test('signing in is not a save, and a wrong password is a place people get stuck', () => {
  const audit = [{ at: at(0), action: 'auth.login_failed' }, { at: at(0, 20), action: 'auth.login_failed' }, { at: at(1), action: 'auth.login', summary: 'pat@shop.test signed in' }, { at: at(2), action: 'location.live.view' }];
  const [v] = visitsOf([], [], audit);
  assert.equal(v.saves, 0);
  assert.deepEqual(v.stuck.map((s) => [s.kind, s.text, s.times, screenName(s.screen)]), [['signin', 'Wrong password', 2, 'Signing in']]);
  assert.deepEqual(v.steps.filter((s) => s.type === 'sign').map((s) => s.text), ['Signed in', 'Looked at the live map']);
});

test('saves join the visit they were made in; older ones become visits of their own', () => {
  const audit = [{ at: at(5), action: 'record.create', collection: 'wireRuns', summary: 'Run 1' }, { at: at(-600), action: 'auth.login', summary: 'signed in' }, { at: at(-590), action: 'record.delete', collection: 'drawings', summary: 'Plan' }, { at: at(-590), action: 'user.prefs' }];
  const out = visitsOf([visit(10)], [{ visitId: 'v1', ...ev(0, 'open', 'wireruns') }], audit);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((v) => [v.tracked, v.saves]), [[true, 1], [false, 1]]);
  assert.equal(savedText(audit[0]), 'Added to wire runs: Run 1');
  assert.deepEqual(reach([visit(10)], out).never.map((s) => s.id), ['parts', 'jobs', 'bending']);
});
