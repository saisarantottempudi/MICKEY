/*
  DOM helpers and the shared design-system pieces. No app state lives here.

  VIEW CONTRACT (every screen follows this; later tasks too)
  ----------------------------------------------------------
  - A screen is a module `js/ui/<name>.js` that exports `render(ctx)` and returns an HTMLElement.
    It may also export `chrome(ctx)` -> {side, top}: its own navigation, shown beside <main> (side, 768px
    and wider) and in the top bar (top, phones). Rebuilt with every render, like the view.
  - ctx = { store, navigate(hash), today, previous, sync, syncConfig, feed, lock }
      store     the object from createStore(db); read `store.state`, call its mutations.
      navigate  navigate('#/accounts') changes route.
      today     today's local ISO date (YYYY-MM-DD), fixed for this render.
      previous  the hash shown before the current route in this session (e.g. '#/home'), or null
                after a direct page load. Overlay routes (#/add) use it to go back on close.
      sync      the js/sync.js engine, or null when sync isn't configured (or still loading).
      feed      the calendar link from js/calendar-feed.js, or null whenever sync is null.
      lock      the app PIN lock from js/ui/lock.js. Views are never rendered while it is locked.
      syncConfig resolveSyncConfig() result: {ok, ...} or {ok: false, reason: 'unset' | 'invalid'}.
  - render is called again from scratch on every store notification and on every hashchange, so
    views keep no state of their own beyond the DOM they return (keep transient UI state in module
    scope if it must survive a re-render, e.g. a dismissed banner).
  - Store arrays come back in arbitrary order: views sort explicitly (dates desc, names asc, ...).
  - Routes: #/ (launcher, the default) #/home #/add #/transactions #/accounts #/insights #/goals #/settings
    #/habits #/todos (#/todos/<boardId>?view=..., see parseTodosRoute). js/routes.js says which module owns a route; app.js picks the chrome from that.
    A query after the route is ignored by the router (e.g. #/add?mode=afford) and is for the view.
    The router loads a view with dynamic import only when its route is listed in VIEWS in app.js:
    add your route there when you ship the module. Unlisted routes show a quiet "Coming soon"
    placeholder; a listed module that fails to load or throws in render() is logged and shows an
    error panel.
  - RE-RENDER RULE (binding): forms and any other stateful UI live in sheets opened with openSheet().
    Sheets are mounted on <body>, outside the re-rendered <main>. A store notification re-renders
    <main> only and must never rebuild or close an open sheet, so a background write (e.g. the
    rates refresh landing) cannot wipe what someone is typing. Sheets close themselves on hashchange
    (Back closes a sheet instead of leaving it over the new screen). A sheet that shows store data
    reads it when opened or subscribes itself (store.subscribe) and unsubscribes in opts.onClose.
  - Money is formatted only with formatMoney / money() below; numbers always use tabular figures.
*/
import { formatMoney } from '../format.js';
import { nextVisibleIndex, tabbableIndex } from './chip-nav.js';
import { createSheetStack } from './sheet-stack.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'line', 'rect', 'defs', 'linearGradient', 'stop', 'clipPath', 'polyline', 'text', 'title', 'pattern']);

function append(el, child) {
  if (child == null || child === false || child === true) return;
  if (Array.isArray(child)) { for (const c of child) append(el, c); return; }
  el.append(child instanceof Node ? child : document.createTextNode(String(child)));
}

/**
 * h(tag, props, ...children). props: attributes, `class`, `on<Event>` handlers, `dataset`,
 * `style` (string or object), boolean attributes (true = present, false/null = absent).
 * Children: strings, nodes, arrays; null/undefined/false are skipped. SVG tags get the SVG namespace.
 */
export function h(tag, props, ...children) {
  const el = SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (/^on[A-Z]/.test(k) && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.setAttribute('class', Array.isArray(v) ? v.filter(Boolean).join(' ') : v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

// ---------------------------------------------------------------- icons
// 24x24, 1.75 stroke, currentColor. Keep the set small.
const ICONS = {
  timer: 'M12 8v5l3 2M9 3h6M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
  document: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6',
  home: 'M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z',
  activity: 'M4 6h16M4 12h10M4 18h7',
  plus: 'M12 5v14M5 12h14',
  accounts: 'M3.5 9.5 12 4.5l8.5 5M5.5 10v7M10 10v7M14 10v7M18.5 10v7M3.5 19.5h17',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  insights: 'M5 19V11M10 19V5M15 19v-6M20 19V9',
  goals: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 16.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zM12 12h.01',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  close: 'M6 6l12 12M18 6 6 18',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  auto: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 3v18',
  chevron: 'M9 6l6 6-6 6',
  info: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 11v5M12 8h.01',
  wallet: 'M4 7.5h14.5a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H5.5A1.5 1.5 0 0 1 4 18V7.5zM4 7.5 15 4.5v3M16 13.75h.01',
  shield: 'M12 3.5 19 6v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6zM9 12l2 2 4-4',
  trend: 'M3.5 16.5 9 11l4 4 7.5-7.5M15 7.5h5.5V13',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  check: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM8.5 12.5l2.5 2.5 4.5-5',
  alert: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 7.5v5.5M12 16.5h.01',
  stop: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM9 9l6 6M15 9l-6 6',
  repeat: 'M17 3.5 20 6.5l-3 3M4 11.5v-1a4 4 0 0 1 4-4h12M7 20.5 4 17.5l3-3M20 12.5v1a4 4 0 0 1-4 4H4',
  bank: 'M3.5 9.5 12 4.5l8.5 5M5.5 10v7M10 10v7M14 10v7M18.5 10v7M3.5 19.5h17',
  piggy: 'M5 11.5a6.5 5.5 0 0 1 11.5-3.4l2.5-1.1v3.5a5.4 5.4 0 0 1 1 1.5h1v3h-1.4a6.6 6.6 0 0 1-2.1 2.2V20h-3v-1.3a8 8 0 0 1-3 0V20h-3v-2.2A5.4 5.4 0 0 1 5 13.5v-2zM15.5 11h.01M9 7.5h4',
  pot: 'M5 9h14l-1.2 9.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8zM4 9h16M9 9V6.5a3 3 0 0 1 6 0V9',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 14.5v2',
  card: 'M3.5 6.5h17v11h-17zM3.5 10h17M7 14.5h3',
  people: 'M9 11a3.25 3.25 0 1 0 0-6.5A3.25 3.25 0 0 0 9 11zM3 19.5c.4-3.2 2.8-5.5 6-5.5s5.6 2.3 6 5.5M16 11a2.75 2.75 0 1 0 0-5.5M17.5 14.2c2 .6 3.3 2.6 3.5 5.3',
  split: 'M12 20v-7.5M12 12.5 6 6.5M12 12.5l6-6M6 10.5V6.5h4M18 10.5V6.5h-4',
  calendar: 'M4.5 6h15v14h-15zM4.5 10h15M8.5 3.5V7M15.5 3.5V7M8 13.5h.01M12 13.5h.01M16 13.5h.01M8 17h.01M12 17h.01',
  search: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM16 16l4.5 4.5',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  trash: 'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M4 4l16 16M10 5.7A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.8M6.5 7.6A16 16 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4-.9M9.9 9.9a3 3 0 0 0 4.2 4.2',
  filter: 'M4 6h16M7 12h10M10 18h4',
  transfer: 'M4 8h14l-3.5-3.5M20 16H6l3.5 3.5',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  move: 'M4 5v14M20 5v14M8 12h8M13 8.5l3.5 3.5-3.5 3.5',
  backspace: 'M9 5.5h11v13H9L3.5 12zM12 9.5l5 5M17 9.5l-5 5',
  archive: 'M4 5h16v4H4zM5.5 9v10h13V9M10 13h4',
  todos: 'M4 6.5l1.5 1.5L8.5 5M4 16.5 5.5 18l3-3M12.5 6.5H20M12.5 16.5H20',
  habits: 'M4.5 5.5h15v14h-15zM4.5 9.5h15M8 13l1.5 1.5L12 12M8 17h.01M12 17h.01M16 17h.01M16 13.5h.01',
};

export const icon = (name, opts) => lineIcon(ICONS[name] ?? ICONS.info, opts);

/** One path drawn as a line icon in the shared style. Decorative unless a label is given. */
export function lineIcon(d, { size = 24, label } = {}) {
  return h('svg', {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'icon',
    'aria-hidden': label ? null : 'true', role: label ? 'img' : null, 'aria-label': label ?? null,
  }, h('path', { d }));
}

// ---------------------------------------------------------------- money
/**
 * Amount as styled spans: sign, currency symbol and minor units are separately styleable
 * (.money-sym, .money-minor). The full formatted string stays the accessible text.
 */
export function money(minor, currency, { className = '' } = {}) {
  const text = formatMoney(Number.isFinite(minor) ? minor : 0, currency);
  const m = text.match(/^(-?)(\D+?)([\d,]+)\.(\d{2})$/);
  if (!m) return h('span', { class: ['money', className] }, text);
  const [, sign, sym, whole, minorPart] = m;
  return h('span', { class: ['money', className], 'aria-label': text },
    h('span', { 'aria-hidden': 'true', class: 'money-parts' },
      sign && h('span', { class: 'money-sign' }, '−'),
      h('span', { class: 'money-sym' }, sym),
      h('span', { class: 'money-whole' }, whole),
      h('span', { class: 'money-minor' }, `.${minorPart}`)));
}

// ---------------------------------------------------------------- segmented control
/** Radio-group style segmented control. options: [{value, label, ariaLabel}] */
export function segmented({ label, value, options, onChange, className = '' }) {
  const group = h('div', { class: ['segmented', className], role: 'radiogroup', 'aria-label': label });
  const buttons = options.map((o) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(o.value === value), 'aria-label': o.ariaLabel ?? null,
    tabindex: o.value === value ? '0' : '-1',
    onClick: () => { if (o.value !== value) onChange(o.value); },
  }, o.label));
  group.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    const next = options[(i + step + options.length) % options.length];
    onChange(next.value);
  });
  group.append(...buttons);
  return group;
}

// ---------------------------------------------------------------- chips
/**
 * Radio chips (single choice) that update in place, so focus and scroll position survive a change.
 * options: [{value, label, icon?, ariaLabel?, className?}]. value may be null (nothing chosen).
 * Arrow keys move the choice over VISIBLE chips only (roving tabindex); Home/End jump. The Tab stop
 * is always a visible chip. Returns the group element with:
 *   group.set(value)    change the selection without calling onChange
 *   group.limit(n)      show only the first n chips (the chosen one always stays visible);
 *                       limit(Infinity) shows all. Returns how many are hidden.
 *   group.focusChoice() focus the Tab-stop chip; group.reveal() scroll the chosen chip into view.
 */
export function chips({ label, labelledby, value, options, onChange, className = '' }) {
  const group = h('div', {
    class: ['chips', className], role: 'radiogroup',
    'aria-label': labelledby ? null : label, 'aria-labelledby': labelledby ?? null,
  });
  let current = value;
  const buttons = options.map((o) => h('button', {
    type: 'button', role: 'radio', class: ['chip', o.className], dataset: { value: String(o.value) },
    'aria-label': o.ariaLabel ?? null,
    onClick: () => choose(o.value),
  }, o.icon != null && h('span', { class: 'chip-icon', 'aria-hidden': 'true' }, o.icon), h('span', { class: 'chip-label' }, o.label)));
  const visible = () => buttons.map((b) => !b.hidden);
  const chosenIndex = () => options.findIndex((o) => o.value === current);
  function paint() {
    const idx = chosenIndex();
    const stop = tabbableIndex(idx, visible());
    buttons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(i === idx));
      b.tabIndex = i === stop ? 0 : -1;
    });
  }
  function choose(v, focus = false) {
    const changed = v !== current;
    current = v;
    paint();
    if (focus) buttons[chosenIndex()]?.focus({ preventScroll: true });
    group.reveal();
    if (changed) onChange?.(v);
  }
  group.addEventListener('keydown', (e) => {
    const keys = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1, Home: 'first', End: 'last' };
    if (!(e.key in keys)) return;
    e.preventDefault();
    const n = nextVisibleIndex(buttons.indexOf(document.activeElement), keys[e.key], visible());
    if (n >= 0) choose(options[n].value, true);
  });
  group.append(...buttons);
  group.set = (v) => { current = v; paint(); };
  /** Show only options whose value passes keep(value); hidden chips are skipped by arrow keys. */
  group.filter = (keep) => {
    buttons.forEach((b, i) => { b.hidden = !keep(options[i].value); });
    paint();
  };
  group.limit = (n) => {
    const idx = chosenIndex();
    let hidden = 0;
    buttons.forEach((b, i) => { b.hidden = i >= n && i !== idx; if (b.hidden) hidden++; });
    paint();
    return hidden;
  };
  group.focusChoice = () => (buttons.find((b) => b.tabIndex === 0) ?? buttons.find((b) => !b.hidden))?.focus();
  /** Scroll a horizontally scrolling group so the chosen chip is visible (no page scroll). */
  group.reveal = () => {
    const b = buttons.find((x) => x.getAttribute('aria-checked') === 'true');
    if (!b || group.scrollWidth <= group.clientWidth) return;
    const g = group.getBoundingClientRect();
    const r = b.getBoundingClientRect();
    if (r.left < g.left || r.right > g.right) group.scrollLeft += r.left - g.left - 8;
  };
  paint();
  return group;
}

// ---------------------------------------------------------------- overlay host
// Where sheets and toasts go: <body>, or, while the app is locked (js/ui/lock.js), the detached element
// holding the app, so nothing can appear over the lock screen.
let detachedHost = null;
const overlayHost = () => detachedHost ?? document.body;
export function setOverlayHost(el) { detachedHost = el; }

// ---------------------------------------------------------------- sheet
export const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
let openCount = 0;
const sheets = createSheetStack(); // Escape closes the topmost sheet wherever focus is
let escapeWired = false;

/**
 * Modal: bottom sheet on phones, centred dialog >= 768px. Returns close().
 * opts: { title, onClose, label, guard } — title renders a header with a close button.
 * guard(close): asked first when the USER closes it (Escape, backdrop, close button); return true to stay
 * open (unsaved edits), and call close() later if they agree. A route change always closes.
 * Backdrop click and Esc close; focus is trapped and restored; body scroll is locked.
 */
export function openSheet(content, opts = {}) {
  if (!escapeWired) { document.addEventListener('keydown', (e) => sheets.onKeydown(e)); escapeWired = true; }
  const prevFocus = document.activeElement;
  const titleId = `sheet-title-${Math.random().toString(36).slice(2, 8)}`;
  let closed = false;

  const panel = h('div', {
    class: 'sheet', role: 'dialog', 'aria-modal': 'true', tabindex: '-1',
    'aria-labelledby': opts.title ? titleId : null, 'aria-label': opts.title ? null : (opts.label ?? 'Dialog'),
  },
  h('div', { class: 'sheet-grip', 'aria-hidden': 'true' }),
  opts.title && h('div', { class: 'sheet-head' },
    h('h2', { id: titleId, class: 'sheet-title' }, opts.title),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onClick: () => ask() }, icon('close'))),
  h('div', { class: 'sheet-body' }, content));
  const root = h('div', { class: 'sheet-root' },
    h('div', { class: 'sheet-scrim', onClick: () => ask() }), panel);
  const ask = () => { if (!closed && !opts.guard?.(close)) close(); };

  function onKey(e) {
    if (e.key !== 'Tab') return; // Escape: the document-level handler closes the topmost sheet
    const items = [...panel.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (!items.length) { e.preventDefault(); panel.focus(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function close() {
    if (closed) return;
    closed = true;
    sheets.remove(ask);
    root.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', close);
    root.classList.remove('is-open');
    root.classList.add('is-closing');
    const done = () => {
      // Restore focus only if nothing else claimed it meanwhile (e.g. a route change focused <main>).
      const active = document.activeElement;
      const unclaimed = !active || active === document.body || root.contains(active);
      root.remove();
      if (--openCount === 0) document.documentElement.classList.remove('scroll-locked');
      if (unclaimed && prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) prevFocus.focus();
      opts.onClose?.();
    };
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) done(); else setTimeout(done, 200);
  }

  root.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', close); // route changes (incl. Back) close the sheet
  overlayHost().append(root);
  openCount++;
  sheets.push(ask);
  document.documentElement.classList.add('scroll-locked');
  // Focus moves in now (not on the next frame, which a hidden tab may never paint); the frame only animates.
  (panel.querySelector('[autofocus]') ?? panel.querySelector(FOCUSABLE) ?? panel).focus({ preventScroll: true });
  requestAnimationFrame(() => root.classList.add('is-open'));
  return close;
}

// ---------------------------------------------------------------- toast
let toastRegion;
/**
 * Polite, auto-dismissing status message.
 * opts.action {label, onClick} adds a button (e.g. Undo). With an action the toast stays 8s, the timer
 * pauses while the toast is hovered or holds focus, and the action runs at most once.
 * opts.focusAction moves keyboard focus to the action (use it when the user was working by keyboard);
 * when the toast goes away while focused, focus returns to opts.returnTo (or where it was before).
 * Returns {focusAction()} to move focus to the action later (e.g. once a closing sheet has settled).
 */
export function toast(msg, { timeout, action, focusAction = false, returnTo = null } = {}) {
  if (!toastRegion || !overlayHost().contains(toastRegion)) {
    toastRegion = h('div', { class: 'toast-region', role: 'status', 'aria-live': 'polite' });
    overlayHost().append(toastRegion);
  }
  let gone = false;
  let remaining = timeout ?? (action ? 8000 : 3200);
  let started = 0;
  let timer = null;
  let returnFocus = null;
  const dismiss = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    const hadFocus = t.contains(document.activeElement);
    t.classList.remove('is-in');
    setTimeout(() => t.remove(), 200);
    if (hadFocus) {
      if (returnFocus && document.contains(returnFocus)) returnFocus.focus({ preventScroll: true });
      else document.getElementById('main')?.focus({ preventScroll: true });
    }
  };
  const run = () => { if (gone) return; started = Date.now(); timer = setTimeout(dismiss, remaining); };
  const pause = () => { if (gone || timer == null) return; clearTimeout(timer); timer = null; remaining = Math.max(1500, remaining - (Date.now() - started)); };
  const resume = () => { if (gone || timer != null || t.matches(':hover') || t.contains(document.activeElement)) return; run(); };
  const btn = action && h('button', {
    type: 'button', class: 'toast-action',
    onClick: () => { if (gone) return; btn.disabled = true; action.onClick(); dismiss(); },
  }, action.label);
  const t = h('div', {
    class: ['toast', action && 'has-action'],
    onMouseenter: pause, onMouseleave: resume, onFocusin: pause,
    onFocusout: () => setTimeout(resume, 0),
  }, h('span', null, msg), btn);
  toastRegion.append(t);
  requestAnimationFrame(() => t.classList.add('is-in'));
  run();
  const focusNow = () => {
    if (!btn || gone) return;
    returnFocus = returnTo ?? document.activeElement;
    btn.focus({ preventScroll: true });
  };
  if (focusAction) focusNow();
  return { focusAction: focusNow };
}

// ---------------------------------------------------------------- announcements
let announcer;
let sayTimer = 0;
/** Put the empty live region on the page. Call it when drawing a view that announces: many screen readers
 * skip a region that arrives with its text already in it. */
export function readyAnnouncer() {
  if (announcer && overlayHost().contains(announcer)) return;
  announcer = h('div', { class: 'announcer visually-hidden', 'aria-live': 'assertive', 'aria-atomic': 'true' });
  overlayHost().append(announcer);
}
/** Say something to screen readers only (e.g. where a dragged card is). The latest message wins; the same
 * one again is read again, because the text is cleared first and set in a later task. */
export function announce(msg) {
  readyAnnouncer();
  clearTimeout(sayTimer);
  announcer.textContent = '';
  sayTimer = setTimeout(() => { announcer.textContent = msg; }, 50);
}
