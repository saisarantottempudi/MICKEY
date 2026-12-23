// Live echo under an amount field: shows the parsed amount ("£10,020,000.00") or a gentle hint
// ("Use a point for pence, e.g. 12.50") as you type, so typos and comma mistakes are visible.
// The visible text updates every keystroke; screen readers hear it once typing pauses or on blur.
import { h } from './dom.js';
import { amountEcho } from './entry-form.js';

const PAUSE_MS = 900;

/** Returns the echo element; call el.update() after the currency changes. */
export function amountEchoFor(input, getCurrency) {
  const visual = h('span', { class: 'amount-echo-text', 'aria-hidden': 'true' });
  const live = h('span', { class: 'visually-hidden', 'aria-live': 'polite' });
  const el = h('p', { class: 'amount-echo' }, visual, live);
  let timer;
  function update(announceNow = false) {
    const r = amountEcho(input.value, getCurrency());
    visual.textContent = r.text;
    el.classList.toggle('is-hint', !r.ok && !!r.text);
    clearTimeout(timer);
    const say = () => { if (live.textContent !== r.text) live.textContent = r.text; };
    if (announceNow) say(); else timer = setTimeout(say, PAUSE_MS);
  }
  input.addEventListener('input', () => update());
  input.addEventListener('blur', () => update(true));
  el.update = () => update();
  return el;
}
