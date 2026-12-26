// The browser's own append() writes the word "null" on the page when it's handed null, so an optional
// block (`cond ? card : null`) has to go through h(el, null, …), which skips empty children.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

const root = fileURLToPath(new URL('../js', import.meta.url));

/** The call's top-level arguments, with everything inside brackets and quotes left out. */
export function argShapes(src, from) {
  const out = []; let depth = 0; let quote = null; let cur = '';
  for (let i = from; i < src.length; i += 1) {
    const c = src[i];
    if (quote) { if (c === '\\') i += 1; else if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if ('([{'.includes(c)) { depth += 1; continue; }
    if (')]}'.includes(c)) { if (depth === 0) break; depth -= 1; continue; }
    if (depth) continue;
    if (c === ',') { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  return [...out, cur.trim()];
}
const canBeEmpty = (a) => !a.startsWith('...') && (/(:|\?|\|\|)\s*(null|undefined|false)$/.test(a) || (a.includes('&&') && !a.includes('?')));

export function findNullAppends(src) {
  const found = [];
  for (const m of src.matchAll(/\.(append|prepend|replaceChildren|before|after)\(/g)) {
    if (argShapes(src, m.index + m[0].length).some(canBeEmpty)) found.push(src.slice(0, m.index).split('\n').length);
  }
  return found;
}

test('the check sees an optional block passed to append()', () => {
  assert.deepEqual(findNullAppends("a.append(x ? h('p', null, 'a, b') : null)"), [1]);
  assert.deepEqual(findNullAppends('a.append(ok && row())'), [1]);
  assert.deepEqual(findNullAppends("a.append(x ? h('p') : h('b', y ? 1 : null))"), []);
  assert.deepEqual(findNullAppends('a.append(...[x ? 1 : null].filter(Boolean))'), []);
});

test('no screen can print the word "null" for a missing block', () => {
  const bad = [];
  for (const f of readdirSync(root, { recursive: true })) {
    if (!f.endsWith('.js') || f.includes('vendor')) continue;
    for (const line of findNullAppends(readFileSync(join(root, f), 'utf8'))) bad.push(`${relative(root, join(root, f))}:${line}`);
  }
  assert.deepEqual(bad, [], 'use h(el, null, …) instead of el.append(…)');
});
