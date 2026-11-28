// The result, pinned in thumb reach while the result card is scrolled out of view (Calculators, Pipe
// bending). On phones and iPad portrait the tool's answer sits on top of the inputs; once the person
// scrolls down to type, a compact copy of it floats above the tab bar (and above the action bar, if
// the screen has one), like the fare in a ride app. Tapping it scrolls back to the full result.
// Wide screens show the result beside the inputs, so the CSS hides the peek there (calcs.css).

/**
 * resultPeek(ui, target) -> { el, set({ label, value, note, tone }) | set(null) }
 * `target` is the element holding the full result. Put `el` anywhere inside the page; it is fixed.
 */
export function resultPeek(ui, target) {
  const { h } = ui;
  const label = h('span', { class: 'result-peek-label' });
  const value = h('strong', { class: 'result-peek-value num' });
  const note = h('span', { class: 'result-peek-note' });
  const el = h('button', {
    type: 'button', class: 'result-peek no-print', hidden: true, 'aria-label': 'Show the full result',
    onClick: () => { ui.haptic?.('light'); target.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); },
  }, h('span', { class: 'result-peek-text' }, label, value), note, ui.icon('chevron-up', 18));
  let has = false;
  let away = false;
  const paint = () => { el.hidden = !(has && away); };
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
    if (!el.isConnected && el.dataset.mounted) { io.disconnect(); return; }
    if (el.isConnected) el.dataset.mounted = '1';
    const e = entries[entries.length - 1];
    // away = the result is above the screen (scrolled past it, or only a sliver left under the nav
    // bar), not merely below the fold
    away = !e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0);
    paint();
  }, { threshold: 0, rootMargin: '-120px 0px 0px 0px' }) : null;
  io?.observe(target);
  return {
    el,
    set(r) {
      has = !!(r && r.value);
      if (has) {
        label.textContent = r.label || '';
        value.textContent = r.value;
        note.textContent = r.note || '';
        note.hidden = !r.note;
        el.dataset.tone = r.tone || '';
      }
      paint();
    },
  };
}
