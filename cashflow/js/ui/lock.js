// Lock screen, background cover and the page events behind auto-lock. Rules live in js/pin.js.
//
// While locked, the app's elements are taken OUT of the document (kept in a detached holder), not just
// covered: no balances, sheets or toasts are left in the page. They go back untouched on unlock, so an
// entry being typed survives. app.js also stops rendering views while locked().
//
// The cover is the same green screen without the keypad, drawn over the app the moment the page is
// hidden, for the app switcher's snapshot. Whether the snapshot is taken after that is up to the system.
//
// TABS: "Lock now" locks every open tab. Automatic locks are per tab: a background tab must not lock the
// one being used (each tab runs its own timer). Unlocking is always per tab.
import { h, icon, setOverlayHost, FOCUSABLE } from './dom.js';
import { createPinVault, createAutoLock, waitText, PIN_KEYS } from '../pin.js';

const ERASE_WORD = 'ERASE';
const LOCK_CHANNEL = 'cashflow-lock';
// A touch that itself triggered the lock ends in a click where a key now is: ignore clicks this soon.
const GHOST_CLICK_MS = 350;

/**
 * getStore()/getSync(): for Forgot PIN; the store may still be opening. onUnlock(): the app is back in the
 * page. Returns { vault, locked, start, lockNow, changed, subscribe }.
 */
export function createLock({ getStore, getSync, onUnlock }) {
  const vault = createPinVault();
  const subs = new Set();
  const holder = document.createElement('div');
  let screen = null; // {root, dispose, onKey} while locked
  let before = null; // {focus, scroll} to restore
  const coverEl = h('div', { class: 'lock-cover', 'aria-hidden': 'true' }, brand());

  const auto = createAutoLock({
    now: () => Date.now(), mono: () => performance.now(), hasPin: vault.hasPin, mode: vault.mode, isLocked: () => !!screen, lock,
    cover: (on) => { if (on) document.body.append(coverEl); else coverEl.remove(); },
    setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id),
  });

  function lock() {
    if (screen) return;
    before = { focus: document.activeElement, scroll: window.scrollY };
    for (const el of [...document.body.children]) if (el !== coverEl && el.tagName !== 'SCRIPT') holder.append(el);
    setOverlayHost(holder);
    document.documentElement.classList.add('is-locked');
    document.title = 'Cashflow';
    screen = lockScreen({ vault, onPass: unlock, onErase: erase });
    document.body.prepend(screen.root);
    screen.enter();
  }

  function unlock() {
    screen.dispose();
    screen.root.remove();
    screen = null;
    document.body.prepend(...holder.childNodes);
    setOverlayHost(null);
    document.documentElement.classList.remove('is-locked');
    auto.reset();
    onUnlock();
    window.scrollTo(0, before.scroll);
    const back = document.contains(before.focus) && before.focus !== document.body ? before.focus
      : document.querySelector('.sheet') ?? document.getElementById('main');
    back?.focus({ preventScroll: true });
  }

  async function erase() {
    const store = getStore();
    if (!store) return 'Cashflow’s storage isn’t open yet. Close other Cashflow tabs, then try again.';
    try {
      const { eraseDevice } = await import('./erase-device.js');
      await eraseDevice(store, getSync());
    } catch { return 'Couldn’t erase. Nothing was deleted. Try again.'; }
    history.replaceState(null, '', '#/home');
    location.reload();
    return null;
  }

  function onKeydown(e) {
    if (screen) {
      e.stopImmediatePropagation(); // nothing of the app may react (e.g. Escape closing a sheet it holds)
      screen.onKey(e);
    } else onActivity(e);
  }
  function onActivity(e) {
    if (!auto.activity()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(LOCK_CHANNEL) : null;
  const notify = () => { for (const fn of [...subs]) fn(); };

  return {
    vault,
    locked: () => !!screen,
    /** Wire page events; locks at once if a PIN is set. Call before anything is rendered. */
    start() {
      window.addEventListener('keydown', onKeydown, true);
      window.addEventListener('pointerdown', onActivity, true);
      let last = 0;
      const moved = () => { const t = performance.now(); if (t - last > 1000) { last = t; auto.activity(); } };
      for (const type of ['wheel', 'scroll', 'pointermove']) window.addEventListener(type, moved, { capture: true, passive: true });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') auto.hidden(); else auto.visible();
      });
      // Leaving into / returning from the back/forward cache may come without a visibility change.
      window.addEventListener('pagehide', () => auto.hidden());
      window.addEventListener('pageshow', (e) => { if (e.persisted) auto.visible(); });
      if (channel) channel.onmessage = (e) => { if (e.data === 'lock' && vault.hasPin()) lock(); };
      window.addEventListener('storage', (e) => {
        if (e.key !== null && !Object.values(PIN_KEYS).includes(e.key)) return;
        // Another tab removed the PIN (which needs the PIN) or erased this device: start afresh.
        if (screen && !vault.hasPin()) { location.reload(); return; }
        screen?.refresh();
        if (e.key !== PIN_KEYS.attempts) auto.rearm(); // nobody did anything in this tab: its idle time runs on
        notify();
      });
      if (vault.hasPin()) lock();
      if (document.visibilityState === 'hidden') auto.hidden();
    },
    lockNow() {
      if (!vault.hasPin()) return;
      lock();
      channel?.postMessage('lock');
    },
    /** Settings changed the PIN or the auto-lock choice. */
    changed() { auto.reset(); notify(); },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

function brand() {
  return [h('div', { class: 'lock-ribbon', 'aria-hidden': 'true' }), h('p', { class: 'lock-name' }, 'Cashflow')];
}

// ---------------------------------------------------------------- the screen
function lockScreen({ vault, onPass, onErase }) {
  const shownAt = performance.now();
  let entry = '';
  let busy = false;
  let timer = null;
  let waiting = false;
  let forgotOpen = false;

  let length = 0; // digits in the PIN, see fit()
  const dots = h('div', { class: 'lock-dots', role: 'img' });
  const msg = h('p', { class: 'lock-msg' });
  // Announcements are separate from the visible line, whose countdown would otherwise be read every second.
  const live = h('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'assertive' });
  const key = (label, onClick, props = {}) => h('button', {
    type: 'button', class: 'lock-key', ...props,
    onClick: () => { if (performance.now() - shownAt > GHOST_CLICK_MS) onClick(); },
  }, label);
  const digit = (d) => key(d, () => press(d));
  const pad = h('div', { class: 'lock-pad', role: 'group', 'aria-label': 'PIN keypad', tabindex: '-1' },
    ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit), h('span'), digit('0'),
    key(icon('backspace', { size: 26 }), erase1, { class: 'lock-key is-quiet', 'aria-label': 'Delete last digit' }));
  const forgot = h('button', { type: 'button', class: 'lock-link', onClick: openForgot }, 'Forgot PIN?');
  const entryView = h('div', { class: 'lock-entry' },
    h('div', { class: 'lock-head' }, h('h1', { class: 'lock-title' }, 'Enter your PIN'), dots, msg),
    h('div', { class: 'lock-keys' }, pad, forgot));
  const root = h('main', { class: 'lock-root', tabindex: '-1' }, brand(), entryView, live);

  function say(text) {
    live.textContent = '';
    setTimeout(() => { live.textContent = text; }, 60);
  }
  function show(text, alert = false) {
    msg.textContent = text;
    msg.classList.toggle('is-alert', alert);
  }
  /** One dot per digit of the PIN; again when another tab changed it to a different length. */
  function fit() {
    const n = vault.length();
    if (n === length) return;
    length = n;
    entry = '';
    dots.textContent = '';
    dots.append(...Array.from({ length: n }, () => h('span', { class: 'lock-dot' })));
    paint();
  }
  function paint() {
    [...dots.children].forEach((d, i) => d.classList.toggle('is-on', i < entry.length));
    dots.setAttribute('aria-label', `${entry.length} of ${length} digits entered`);
  }
  function press(d) {
    if (busy || waiting || entry.length >= length) return;
    if (!entry) show('');
    dots.classList.remove('is-wrong');
    entry += d;
    paint();
    if (entry.length === length) submit();
  }
  function erase1() {
    if (busy || waiting) return;
    entry = entry.slice(0, -1);
    paint();
  }
  async function submit() {
    if (busy || waiting) return;
    if (entry.length < length) { const t = `Enter all ${length} digits`; show(t); say(t); return; }
    busy = true;
    show('Checking…');
    const r = await vault.verify(entry);
    busy = false;
    entry = '';
    if (r.ok) { onPass(); return; }
    if (r.reason === 'none') { location.reload(); return; }
    fit(); paint();
    if (r.waitMs > 0) { refresh(); return; }
    const text = r.reason === 'error' ? 'Couldn’t check the PIN. Try again.' : `Incorrect PIN, ${r.triesLeft} ${r.triesLeft === 1 ? 'try' : 'tries'} left`;
    dots.classList.add('is-wrong');
    show(text, true);
    say(text);
  }

  /** Follow the lockout: disable the keys and count down, or give them back. */
  function refresh() {
    if (!busy) fit();
    clearTimeout(timer);
    const ms = vault.remaining();
    if (ms > 0) {
      const text = `Too many tries. Try again in ${waitText(ms)}.`;
      show(text, true);
      if (!waiting) { waiting = true; entry = ''; paint(); say(text); setKeys(true); }
      timer = setTimeout(refresh, Math.min(1000, ms));
    } else if (waiting) {
      waiting = false;
      setKeys(false);
      show('You can try again now.');
      if (!forgotOpen) say('You can try again now.');
    }
  }
  function setKeys(off) {
    const hadFocus = pad.contains(document.activeElement);
    for (const b of pad.querySelectorAll('button')) b.disabled = off;
    if (hadFocus) pad.focus({ preventScroll: true }); // a disabled button would drop focus to nowhere
  }

  // -------------------------------------------------------------- forgot PIN
  function openForgot() {
    forgotOpen = true;
    const input = h('input', {
      id: 'lock-erase', class: 'input', type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false',
      'aria-describedby': 'lock-erase-help', onInput: () => ready(),
    });
    const help = h('p', { id: 'lock-erase-help', class: 'field-help', 'aria-live': 'polite' });
    const btn = h('button', { type: 'submit', class: 'btn btn-danger save-btn' }, icon('trash', { size: 18 }), 'Erase this device’s data');
    let working = false;
    const ready = () => {
      const ok = input.value.trim() === ERASE_WORD;
      btn.setAttribute('aria-disabled', String(!ok));
      help.textContent = ok ? 'Ready. This can’t be undone.' : `Type ${ERASE_WORD} in capitals to turn on the button.`;
      return ok;
    };
    const form = h('form', {
      class: 'lock-panel erase-form', novalidate: true, 'aria-labelledby': 'lock-forgot-title',
      onSubmit: async (e) => {
        e.preventDefault();
        if (!ready()) { input.focus(); return; }
        if (working) return;
        working = true;
        help.textContent = 'Erasing…';
        const problem = await onErase();
        working = false;
        if (problem) help.textContent = problem;
      },
    },
    h('h1', { id: 'lock-forgot-title', class: 'lock-panel-title', tabindex: '-1' }, 'Forgot your PIN?'),
    h('p', null, 'A PIN can’t be recovered. The only way back in is to erase Cashflow’s data on this device, which removes the PIN too.'),
    h('ul', { class: 'lock-ways' },
      h('li', null, 'If you use sync, sign in again afterwards and your synced data comes back. Changes that hadn’t synced yet are lost.'),
      h('li', null, 'If you have a backup file, import it afterwards from Settings.'),
      h('li', null, 'Without either, the data is gone for good.')),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'lock-erase' }, `Type ${ERASE_WORD} to confirm`), input, help),
    h('div', { class: 'lock-panel-actions' }, btn, h('button', { type: 'button', class: 'btn', onClick: closeForgot }, 'Back to PIN')));
    ready();
    entryView.replaceWith(form);
    form.querySelector('h1').focus({ preventScroll: true });
    root.scrollTop = 0;
    root.forgot = form;
  }
  function closeForgot() {
    forgotOpen = false;
    root.forgot.replaceWith(entryView);
    root.forgot = null;
    forgot.focus({ preventScroll: true });
  }

  // -------------------------------------------------------------- keyboard
  function onKey(e) {
    if (e.isComposing) return;
    if (e.key === 'Tab') { trap(e); return; }
    if (forgotOpen) { if (e.key === 'Escape') { e.preventDefault(); closeForgot(); } return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); if (!e.repeat) press(e.key); }
    else if (e.key === 'Backspace') { e.preventDefault(); erase1(); }
    else if (e.key === 'Enter' && document.activeElement?.tagName !== 'BUTTON') { e.preventDefault(); submit(); }
  }
  function trap(e) {
    const items = [...root.querySelectorAll(FOCUSABLE)];
    const at = items.indexOf(document.activeElement);
    if (e.shiftKey ? at <= 0 : at === items.length - 1) { e.preventDefault(); items[e.shiftKey ? items.length - 1 : 0]?.focus(); }
  }

  fit();
  return {
    root, onKey, refresh,
    enter() { pad.focus({ preventScroll: true }); refresh(); },
    dispose() { clearTimeout(timer); },
  };
}
