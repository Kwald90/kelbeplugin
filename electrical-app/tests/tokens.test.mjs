// Design tokens: tokens.css is generated from replica/design/tokens.json and every colour pair
// passes WCAG AA in light and dark (tools/gen-tokens.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCss, contrastReport, readTokens, CSS_PATH } from '../../tools/gen-tokens.mjs';

test('tokens.css matches tokens.json (run node tools/gen-tokens.mjs)', () => {
  // git may check the file out with CRLF line endings
  assert.equal(readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n'), buildCss(readTokens()));
});

test('every colour pair passes WCAG AA in light and dark', () => {
  const bad = contrastReport(readTokens()).filter((r) => !r.ok);
  assert.deepEqual(bad, []);
});

test('light and dark define the same colour roles', () => {
  const t = readTokens();
  assert.deepEqual(Object.keys(t.dark).sort(), Object.keys(t.color).sort());
});

test('the system font comes first and no web font is loaded', () => {
  const t = readTokens();
  assert.match(t.font.sans, /^-apple-system/);
  assert.doesNotMatch(buildCss(t), /@import|@font-face|url\(/);
});
