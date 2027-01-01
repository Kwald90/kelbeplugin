#!/usr/bin/env node
// Design tokens: replica/design/tokens.json -> electrical-app/css/tokens.css.
//
//   node tools/gen-tokens.mjs           write tokens.css (fails on a WCAG AA contrast failure)
//   node tools/gen-tokens.mjs --check   exit 1 when tokens.css is not what the JSON generates
//
// Every colour pair in "pairs" is checked in light ("color") and dark ("dark"): 4.5:1 for text,
// 3:1 for "large" text and "ui" parts (icons on tiles, input borders, focus rings).
// No dependencies: tests/tokens.test.mjs imports buildCss() and contrastReport().
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const JSON_PATH = resolve(root, 'replica/design/tokens.json');
export const CSS_PATH = resolve(root, 'electrical-app/css/tokens.css');

const px = (n) => (typeof n === 'number' ? (n === 0 ? '0' : `${n}px`) : n);

function colorLines(colors, indent) {
  return Object.entries(colors).map(([k, v]) => `${indent}--${k}: ${v};`);
}

/** The whole tokens.css text for a token object. */
export function buildCss(t) {
  const out = ['/* Generated from replica/design/tokens.json by tools/gen-tokens.mjs. Do not edit by hand.',
    '   Components use these roles, never raw hex. Change the JSON, then run node tools/gen-tokens.mjs. */', ':root {'];
  out.push(...colorLines(t.color, '  '), '');
  for (const [k, v] of Object.entries(t.font)) out.push(`  --font-${k}: ${v};`);
  out.push('');
  for (const [k, v] of Object.entries(t.type)) {
    out.push(`  --fs-${k}: ${px(v.size)}; --lh-${k}: ${px(v.line)};${v.weight ? ` --fw-${k}: ${v.weight};` : ''}`);
  }
  out.push('');
  out.push('  ' + t.space.slice(1).map((n, i) => `--s${i + 1}: ${px(n)};`).join(' '));
  out.push('  ' + Object.entries(t.radius).map(([k, v]) => `--r-${k}: ${px(v)};`).join(' '));
  out.push('');
  for (const [k, v] of Object.entries(t.shadow)) out.push(`  --shadow-${k}: ${v};`);
  out.push('');
  out.push('  ' + Object.entries(t.motion).map(([k, v]) => `--${k}: ${v};`).join(' '));
  out.push('  ' + Object.entries(t.layout).map(([k, v]) => `--${k}: ${px(v)};`).join(' '));
  out.push('  color-scheme: light;', '}', '');
  const dark = (indent) => [...colorLines(t.dark, indent), ...Object.entries(t.shadowDark || {}).map(([k, v]) => `${indent}--shadow-${k}: ${v};`), `${indent}color-scheme: dark;`];
  // Dark is for screens: paper is white, so print (and the iPhone app's print sheet, .is-printing) stays light.
  out.push('@media screen and (prefers-color-scheme: dark) {', '  :root:not([data-theme="light"]):not(.is-printing) {', ...dark('    '), '  }', '}');
  out.push('@media screen {', '  :root[data-theme="dark"]:not(.is-printing) {', ...dark('    '), '  }', '}', '');
  return out.join('\n');
}

// ---- WCAG 2 contrast ----
const hex = (v) => /^#([0-9a-f]{6})$/i.exec(String(v).trim())?.[1];
function luminance(h) {
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function ratio(a, b) {
  const [x, y] = [luminance(hex(a)), luminance(hex(b))];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** [{ mode, fg, bg, size, ratio, ok }] for every pair in both modes. */
export function contrastReport(t) {
  const rows = [];
  for (const [mode, colors] of [['light', t.color], ['dark', t.dark]]) {
    for (const [fg, bg, size = 'normal'] of t.pairs) {
      const need = size === 'normal' ? 4.5 : 3;
      if (!hex(colors[fg]) || !hex(colors[bg])) { rows.push({ mode, fg, bg, size, ratio: 0, ok: false, error: 'not a #rrggbb colour' }); continue; }
      const r = ratio(colors[fg], colors[bg]);
      rows.push({ mode, fg, bg, size, ratio: Math.round(r * 100) / 100, ok: r >= need });
    }
  }
  return rows;
}

export const readTokens = () => JSON.parse(readFileSync(JSON_PATH, 'utf8'));

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const t = readTokens();
  const css = buildCss(t);
  const bad = contrastReport(t).filter((r) => !r.ok);
  for (const r of bad) console.error(`contrast FAIL ${r.mode}: ${r.fg} on ${r.bg} ${r.ratio}:1 (${r.size})${r.error ? ' ' + r.error : ''}`);
  if (process.argv.includes('--check')) {
    const now = readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n'); // git may check it out with CRLF
    if (now !== css) { console.error('tokens.css is out of date: run node tools/gen-tokens.mjs'); process.exit(1); }
    console.log('tokens.css is up to date');
  } else {
    writeFileSync(CSS_PATH, css);
    console.log(`wrote ${CSS_PATH}`);
  }
  if (bad.length) process.exit(1);
}
