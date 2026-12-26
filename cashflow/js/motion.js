// Small movements that show what changed. Everything here is decoration: it never delays an action, a new
// movement replaces one still running, and none of it runs when the device asks for reduced motion.

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const SPRING = 'cubic-bezier(0.34, 1.56, 0.64, 1)';
const MOVE_MS = 260;
const KEYED = '[data-motion], [data-task], tr[id^="task-"]';
const FIGURES = '.hero-figure, .safe-figure, .acc-total, .ins-figure, .detail-figure, .book-status';
const CARDS = '.book, .acc-item, .goal-card, .habit-card, .task-card, .txn-item, .todo-row, .rule-row';
const POINTABLE = '.panel, .forecast, .task-card, .habit-card, .goal-card';
const MAGNETS = '.btn-primary, .book, .tab-add';
const ORDER = ['launcher', 'home', 'transactions', 'accounts', 'insights', 'goals', 'add', 'habits', 'todos', 'settings', 'privacy', 'cookies', 'terms'];
const DASH = 'M7.5 12.5L12 12.5L16.5 12.5';
const TICK = 'M7.5 12.5L10.5 15.5L16.5 9';

export const motionOn = () => typeof Element !== 'undefined' && !!Element.prototype.animate
  && typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- pure
/** 1 forward (in from the right), -1 back (in from the left), 0 no slide. */
export function navDirection(from, to) {
  const a = ORDER.indexOf(from);
  const b = ORDER.indexOf(to);
  return a < 0 || b < 0 ? 0 : Math.sign(b - a);
}

const NUMBER = /\d[\d,]*(\.\d+)?/g;
function figure(text) {
  const found = String(text).match(NUMBER);
  if (found?.length !== 1) return null;
  const sign = /[−-]\D*\d/.test(text) ? -1 : 1;
  return { raw: found[0], value: sign * Number(found[0].replace(/,/g, '')) };
}

/** The text t (0..1) of the way from one money figure to another; `to` itself when either isn't one. */
export function lerpNumberText(from, to, t) {
  const a = figure(from);
  const b = figure(to);
  const shell = (s) => String(s).replace(NUMBER, '').replace(/[−-]/, '');
  if (!a || !b || t >= 1 || shell(from) !== shell(to)) return to;
  if (t <= 0) return from;
  const value = a.value + (b.value - a.value) * t;
  const places = b.raw.split('.')[1]?.length ?? 0;
  const lakh = String(to).includes('₹');
  const digits = Math.abs(value).toLocaleString(lakh ? 'en-IN' : 'en-GB', { minimumFractionDigits: places, maximumFractionDigits: places });
  const shape = value < 0 ? (a.value < 0 ? from : to) : (a.value >= 0 ? from : to);
  return String(shape).replace(NUMBER, digits);
}

/** Path data t of the way between two paths made of the same commands. */
export function lerpPath(from, to, t) {
  const end = to.match(/-?\d+(\.\d+)?/g);
  let i = 0;
  return from.replace(/-?\d+(\.\d+)?/g, (n) => String(Math.round((Number(n) + (Number(end[i++]) - Number(n)) * t) * 100) / 100));
}

// ---------------------------------------------------------------- redraws: move, enter, leave, count, morph
const keyOf = (el) => el.dataset?.motion ?? el.getAttribute('data-task') ?? el.id;
const figureKeys = (root) => [...root.querySelectorAll(FIGURES)].map((el, i) => [`${el.getAttribute('class')}#${i}`, el]);
const textOf = (el) => el.getAttribute('aria-label') ?? el.querySelector('.money[aria-label]')?.getAttribute('aria-label') ?? el.textContent;

/** What is on screen now, to compare with after a redraw. null when nothing should move. */
export function snapshot(root) {
  if (!motionOn()) return null;
  return {
    items: new Map([...root.querySelectorAll(KEYED)].map((el) => [keyOf(el), { el, rect: el.getBoundingClientRect() }])),
    figures: new Map(figureKeys(root).map(([k, el]) => [k, textOf(el)])),
    ticks: new Map([...root.querySelectorAll('.tick-btn[aria-pressed]')].map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-pressed')])),
  };
}

function frames(ms, step) {
  const start = performance.now();
  const next = (now) => {
    const t = Math.min(1, (now - start) / ms);
    if (step(1 - (1 - Math.max(0, t)) ** 3) !== false && t < 1) requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
}

function count(el, from) {
  const to = textOf(el);
  if (from === to || lerpNumberText(from, to, 0.5) === to) return;
  const final = [...el.childNodes];
  const shown = el.textContent === to ? to : null;
  // Only plain figures and the money() span are rewritten; the real nodes come back at the end.
  if (!shown && !el.querySelector('.money[aria-label]')) return;
  frames(600, (t) => {
    if (!el.isConnected) return false;
    if (t < 1) el.textContent = lerpNumberText(from, to, t); else el.replaceChildren(...final);
    return true;
  });
}

function leave(root, { el, rect }) {
  const box = root.getBoundingClientRect();
  const ghost = el.cloneNode(true);
  for (const n of [ghost, ...ghost.querySelectorAll('[id], [data-motion], [data-task]')]) for (const a of ['id', 'data-motion', 'data-task']) n.removeAttribute(a);
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  ghost.classList.add('motion-ghost');
  Object.assign(ghost.style, { left: `${rect.left - box.left}px`, top: `${rect.top - box.top + root.scrollTop}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  root.append(ghost);
  ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(32px) scale(0.95)' }], { duration: 240, easing: EASE, fill: 'forwards' })
    .finished.catch(() => {}).finally(() => ghost.remove());
}

/** After the redraw: slide to new places, fade newcomers in where they are, show removed ones leaving. */
export function play(root, before) {
  if (!before) return;
  const now = new Map([...root.querySelectorAll(KEYED)].map((el) => [keyOf(el), el]));
  const shared = [...now.keys()].some((k) => before.items.has(k));
  for (const [key, el] of now) {
    const old = before.items.get(key);
    if (!old) {
      if (before.items.size) el.animate([{ opacity: 0, transform: 'scale(0.9)' }, { opacity: 1, transform: 'none' }], { duration: MOVE_MS, easing: SPRING });
      continue;
    }
    const r = el.getBoundingClientRect();
    const dx = old.rect.left - r.left;
    const dy = old.rect.top - r.top;
    if (dx || dy) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: EASE });
  }
  // A screen filtered to something else entirely isn't a deletion.
  const gone = [...before.items].filter(([k]) => !now.has(k));
  if (gone.length <= 3 && (shared || before.items.size <= 3)) for (const [, item] of gone) leave(root, item);
  for (const [key, el] of figureKeys(root)) if (before.figures.has(key)) count(el, before.figures.get(key));
  for (const el of root.querySelectorAll('.tick-btn[aria-pressed="true"]')) {
    if (before.ticks.get(el.getAttribute('aria-label')) !== 'false') continue;
    const path = el.querySelector('.tick-check');
    frames(300, (t) => { path?.setAttribute('d', lerpPath(DASH, TICK, t)); });
  }
}

/** Redraws part of a screen (a list in a sheet) with the same movements. */
export function animateRedraw(root, redraw) {
  const before = snapshot(root);
  redraw();
  play(root, before);
}

export function slide(el, direction) {
  if (!direction || !motionOn()) return;
  for (const a of el.getAnimations()) a.cancel();
  el.animate([{ opacity: 0, transform: `translateX(${direction * 32}px)` }, { opacity: 1, transform: 'none' }], { duration: MOVE_MS, easing: EASE });
}

// ---------------------------------------------------------------- pointer, sheets, tab highlight
function segments() {
  return new Map([...document.querySelectorAll('.segmented[aria-label]')].map((g) => [g.getAttribute('aria-label'), g.querySelector('[aria-checked="true"]')?.getBoundingClientRect()]));
}

/** The highlight slides from the old choice to the new one, however the control is redrawn. */
function slideSegments(before) {
  for (const g of document.querySelectorAll('.segmented[aria-label]')) {
    const old = before.get(g.getAttribute('aria-label'));
    const on = g.querySelector('[aria-checked="true"]');
    const r = on?.getBoundingClientRect();
    if (!old || !r || !r.width || Math.abs(old.left - r.left) < 1) continue;
    on.animate([{ transform: `translateX(${old.left - r.left}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: EASE, pseudoElement: '::before' });
  }
}

export function moveTabIndicator(bar) {
  const mark = bar?.querySelector('.tab-mark');
  const on = bar?.querySelector('.tab.is-active:not(.tab-add)');
  if (!mark) return;
  mark.hidden = !on || !on.offsetWidth;
  if (mark.hidden) return;
  mark.style.width = `${on.offsetWidth}px`;
  mark.style.transform = `translateX(${on.offsetLeft}px)`;
}

export function startMotion() {
  if (!motionOn()) return;
  let origin = null;
  let magnet = null;
  const watch = () => { const before = segments(); requestAnimationFrame(() => requestAnimationFrame(() => slideSegments(before))); };
  document.addEventListener('click', (e) => {
    origin = e.target.closest?.(CARDS)?.getBoundingClientRect() ?? null;
    watch();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key.startsWith('Arrow')) watch(); }, true);

  // A sheet opened from a card grows out of that card.
  new MutationObserver((records) => {
    for (const node of records.flatMap((r) => [...r.addedNodes])) {
      const sheet = node.classList?.contains('sheet-root') && node.querySelector('.sheet');
      if (!sheet || !origin) continue;
      const from = origin;
      origin = null;
      requestAnimationFrame(() => {
        const w = sheet.offsetWidth;
        const h = sheet.offsetHeight;
        if (!w || !h) return;
        const box = node.getBoundingClientRect();
        const left = box.left + sheet.offsetLeft;
        const top = box.top + sheet.offsetTop;
        sheet.animate([
          { transformOrigin: '0 0', transform: `translate(${from.left - left}px, ${from.top - top}px) scale(${from.width / w}, ${from.height / h})`, opacity: 0.4 },
          { transformOrigin: '0 0', transform: 'none', opacity: 1 },
        ], { duration: 320, easing: EASE });
      });
    }
  }).observe(document.body, { childList: true, subtree: true });

  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  document.addEventListener('pointermove', (e) => {
    const lit = e.target.closest?.(POINTABLE);
    if (lit) {
      const r = lit.getBoundingClientRect();
      lit.style.setProperty('--mx', `${e.clientX - r.left}px`);
      lit.style.setProperty('--my', `${e.clientY - r.top}px`);
    }
    const pull = e.target.closest?.(MAGNETS) ?? null;
    if (magnet && magnet !== pull) magnet.style.translate = '';
    magnet = pull;
    if (!pull) return;
    const r = pull.getBoundingClientRect();
    const lean = (p, mid, size) => Math.max(-6, Math.min(6, ((p - mid) / size) * 12));
    pull.style.translate = `${lean(e.clientX, r.left + r.width / 2, r.width)}px ${lean(e.clientY, r.top + r.height / 2, r.height)}px`;
  }, { passive: true });
  document.addEventListener('pointerleave', () => { if (magnet) magnet.style.translate = ''; magnet = null; });
}
