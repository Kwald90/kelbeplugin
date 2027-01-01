// Printing something other than the screen: a copy is put on the page, printed, and taken away.
//
// A desktop browser's print() waits until its window closes. iPhone, iPad and Android browsers return at
// once and lay the page out later (again when the paper size changes), and say 'afterprint' too early.
// Taking the copy away on a timer printed the screen behind it instead. So there the copy stays until the
// person is back on the page: their next tap, key or screen. It only shows on paper, so nobody sees it.
// In the iPhone app, lib/native.js says 'afterprint' when the print sheet has closed.
import { isNativeApp } from './native.js';

let current = null;

const printsLater = () => {
  const n = globalThis.navigator || {};
  // An iPad says it is a Mac; only an iPad has a touch screen.
  return !isNativeApp() && (/iP(?:hone|ad|od)|Android/i.test(n.userAgent || '') || (/^Mac/.test(n.platform || '') && n.maxTouchPoints > 1));
};

/** Print with a change in place: `apply()` makes it and returns how to undo it. */
export function printWith(apply, wait = 50) {
  current?.(); // an earlier copy still waiting
  const undo = apply(), later = printsLater(), back = ['pointerdown', 'keydown', 'hashchange'];
  const done = () => {
    if (current !== done) return;
    current = null;
    removeEventListener('afterprint', done);
    for (const e of back) removeEventListener(e, done, true);
    undo();
  };
  current = done;
  if (!later) addEventListener('afterprint', done);
  setTimeout(() => {
    if (current !== done) return;
    window.print();
    // Also where 'afterprint' never comes.
    if (current === done) for (const e of back) addEventListener(e, done, true);
  }, wait);
}

/** Print one node alone. `bodyClass` is what the screen's print styles hide everything else by. */
export function printCopy(node, bodyClass, wait) {
  printWith(() => {
    document.body.append(node);
    document.body.classList.add(bodyClass);
    return () => { node.remove(); document.body.classList.remove(bodyClass); };
  }, wait);
}
