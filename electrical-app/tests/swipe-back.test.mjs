import { test } from 'node:test';
import assert from 'node:assert/strict';
import { swipeAllowed, swipedJustNow } from '../js/lib/swipe-back.js';

const page = ({ canvasOpen = false, surfaces = [] } = {}) => ({
  body: { classList: { contains: (c) => c === 'canvas-open' && canvasOpen } },
  querySelector: (sel) => (sel.split(',').map((s) => s.trim()).some((s) => surfaces.includes(s)) ? {} : null),
});

test('iOS edge swipe back: on for ordinary screens, off wherever you draw or sign', () => {
  assert.equal(swipeAllowed(page()), true, 'lists, forms and job pages');
  assert.equal(swipeAllowed(page({ canvasOpen: true })), false, 'the drawing editor');
  assert.equal(swipeAllowed(page({ surfaces: ['.cv-canvas'] })), false, 'a drawing canvas');
  assert.equal(swipeAllowed(page({ surfaces: ['.wr-trace-canvas'] })), false, 'tracing a wire run');
  assert.equal(swipeAllowed(page({ surfaces: ['.sf-sig-canvas'] })), false, 'signing a safety form');
  assert.equal(swipeAllowed(null), true, 'no page yet');
});

test('no swipe seen: the route keeps its own animation', () => {
  assert.equal(swipedJustNow(), false);
});
