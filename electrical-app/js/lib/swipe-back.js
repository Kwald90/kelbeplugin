// iOS edge swipe back and forward, like Safari (MainViewController.swift turns on WKWebView's
// allowsBackForwardNavigationGestures and listens on the "ftSwipeBack" message handler).
//
//  - The gesture is switched off while a drawing surface is on screen (the drawing editor, a wire-run
//    trace, a signature pad), so a stroke that starts at the edge of the screen is a stroke, not Back.
//  - WebKit already slides the previous screen in from its snapshot, so the route that follows a swipe
//    skips the app's own push/pop animation (swipedJustNow) instead of sliding in a second time.
//
// In a browser (no handler) this does nothing.

/** Screens where the edge swipe is off: anything you draw or sign on with a finger or the Pencil. */
const DRAWING = '.cv-canvas, .wr-trace-canvas, .sf-sig-canvas';
const EDGE_PX = 24; // WebKit's edge zone is about 20 pt
const SWIPE_MS = 1500; // a swipe's hashchange arrives when the finger lifts

const handler = () => globalThis.window?.webkit?.messageHandlers?.ftSwipeBack || null;

let enabled = null; // what the native side was last told
let edge = null; // { x, at } for a touch that started at the left or right edge
let swipedAt = 0;

/** Pure: should the edge swipe be on, given the page? */
export function swipeAllowed(doc) {
  if (!doc?.body) return true;
  if (doc.body.classList.contains('canvas-open')) return false;
  return !doc.querySelector(DRAWING);
}

function sync() {
  const h = handler();
  if (!h) return;
  const on = swipeAllowed(document);
  if (on === enabled) return;
  enabled = on;
  try { h.postMessage(on); } catch { /* the native side went away */ }
}

/** Did an edge swipe (not a tap on a Back button near the edge) just happen? Clears itself. */
export function swipedJustNow(now = Date.now()) {
  const hit = swipedAt && now - swipedAt < SWIPE_MS;
  swipedAt = 0;
  return Boolean(hit);
}

/** Start watching (app.js, once). */
export function initSwipeBack() {
  if (!handler() || typeof document === 'undefined') return;
  addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    edge = t && (t.clientX <= EDGE_PX || t.clientX >= innerWidth - EDGE_PX) ? { x: t.clientX } : null;
  }, { passive: true, capture: true });
  addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (edge && t && Math.abs(t.clientX - edge.x) > 20) swipedAt = Date.now();
  }, { passive: true, capture: true });
  // WebKit takes the touch over once its gesture starts: the page sees touchcancel.
  addEventListener('touchcancel', () => { if (edge) swipedAt = Date.now(); }, { passive: true, capture: true });

  let queued = false;
  const later = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; sync(); }); };
  // Two observers: observing the same node twice with one observer replaces the first options.
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true }); // a drawing surface added or removed
  new MutationObserver(later).observe(document.body, { attributes: true, attributeFilter: ['class'] }); // body.canvas-open
  sync();
}
