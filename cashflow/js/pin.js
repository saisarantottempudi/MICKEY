// App PIN: hashing, wrong-try lockout, auto-lock decision and timers. No DOM (screens: js/ui/lock.js,
// js/ui/settings-security.js).
//
// WHAT IT IS: a privacy screen for someone who picks up an unlocked device. It is NOT encryption: the
// data in IndexedDB stays readable to anyone who can use developer tools or read the browser profile,
// and clearing this site's data removes the PIN (together with the local data).
//
// STORAGE: localStorage on this device only (PIN_KEYS). Never in the synced settings, a backup or sync;
// the ids are also listed in DEVICE_LOCAL_SETTINGS (js/models.js) so a stray record is dropped.
//
// LOCKOUT: a try is counted BEFORE it is checked, so closing the page mid-check gives no free try.
// While a page stays open the wait is also measured on the monotonic clock, so moving the device clock
// forward doesn't shorten it. Limits: after a reload only the wall clock is left, so clock forward +
// reload does skip the rest of a wait; and where the monotonic clock pauses during sleep, a wait may
// last up to that long again after waking. If storage refuses writes, tries count in memory only.

export const PIN_KEYS = Object.freeze({
  pin: 'cashflow.pin', // {v, len, salt, iters, hash}; len (4-8) is missing in older records, which are 6 long
  attempts: 'cashflow.pinAttempts', // {fails, at, until}
  autoLock: 'cashflow.pinAutoLock', // one of AUTO_LOCK_MODES
});
export const PIN_MIN = 4;
export const PIN_MAX = 8;
const OLD_LENGTH = 6;
export const MIN_ITERS = 210000;
const MAX_ITERS = 5000000; // a damaged record must not hang the page
const FREE_TRIES = 5;
const DELAYS = [30e3, 60e3, 5 * 60e3, 15 * 60e3];

export const AUTO_LOCK_MODES = Object.freeze(['hidden30', '1', '5', '15', 'never']);
export const DEFAULT_AUTO_LOCK = 'hidden30';
const HIDDEN_MS = 30e3;

const err = (m) => new Error(m);

// ---------------------------------------------------------------- PIN and hash
export const isPin = (s) => typeof s === 'string' && /^[0-9]+$/.test(s) && s.length >= PIN_MIN && s.length <= PIN_MAX;

/** Easy to guess: a run (123456, 654321) or a repeated 1-4 digit block (0000, 121212, 12341234). */
export function isTrivialPin(pin) {
  const steps = [...pin].slice(1).map((d, i) => Number(d) - Number(pin[i]));
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return true;
  return [1, 2, 3, 4].some((n) => n < pin.length && pin.length % n === 0 && pin === pin.slice(0, n).repeat(pin.length / n));
}

const toB64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));

/** Compares every byte whatever the first difference is. */
export function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function derive(pin, salt, iterations, crypto) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

export async function makePinRecord(pin, { iters = MIN_ITERS, crypto = globalThis.crypto } = {}) {
  if (!isPin(pin)) throw err('InvalidPin');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { v: 1, len: pin.length, salt: toB64(salt), iters, hash: toB64(await derive(pin, salt, iters, crypto)) };
}

/** The stored record, or null when it is missing or damaged. */
export function parsePinRecord(raw) {
  try {
    const r = JSON.parse(raw);
    const ok = r?.v === 1 && Number.isInteger(r.iters) && r.iters > 0 && r.iters <= MAX_ITERS
      && (r.len === undefined || (Number.isInteger(r.len) && r.len >= PIN_MIN && r.len <= PIN_MAX))
      && fromB64(r.salt).length === 16 && fromB64(r.hash).length === 32;
    return ok ? r : null;
  } catch { return null; }
}

export async function checkPin(pin, record, { crypto = globalThis.crypto } = {}) {
  return equalBytes(await derive(pin, fromB64(record.salt), record.iters, crypto), fromB64(record.hash));
}

// ---------------------------------------------------------------- lockout schedule
/** Wait after the n-th wrong try in a row. */
export const lockoutDelay = (fails) => (fails < FREE_TRIES ? 0 : DELAYS[Math.min(fails - FREE_TRIES, DELAYS.length - 1)]);
export const triesLeft = (fails) => Math.max(0, FREE_TRIES - fails);

/** "30 seconds", "1 minute 5 seconds". */
export function waitText(ms) {
  const total = Math.max(1, Math.ceil(ms / 1000));
  const part = (n, unit) => (n ? `${n} ${unit}${n === 1 ? '' : 's'}` : '');
  return [part(Math.floor(total / 60), 'minute'), part(total % 60, 'second')].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------- vault (device-local storage)
const defaultStorage = () => { try { return globalThis.localStorage; } catch { return null; } };

/**
 * The PIN of this device. verify/change/remove resolve {ok, reason, triesLeft, waitMs}; reason is
 * 'wrong' | 'locked' (still waiting) | 'none' (no PIN any more) | 'error' (couldn't check).
 * A damaged record counts as a PIN nothing matches (fails closed): only an erase gets past it.
 */
export function createPinVault({
  storage = defaultStorage(), crypto = globalThis.crypto, iters = MIN_ITERS,
  now = Date.now, mono = () => performance.now(),
} = {}) {
  const read = (k) => { try { return storage.getItem(k); } catch { return null; } };
  const drop = (k) => { try { storage.removeItem(k); } catch { /* blocked: nothing stored either */ } };
  const write = (k, v) => { try { storage.setItem(k, v); return storage.getItem(k) === v; } catch { return false; } };
  const hasPin = () => read(PIN_KEYS.pin) !== null;

  // Tries that couldn't be saved (storage full or refusing writes) count in memory, so guessing is
  // never free while the page is open. Only a reload forgets them.
  let unsaved = null;
  let wait = null; // {until, end}: the lockout this page has seen, on the monotonic clock

  function attempts() {
    let saved = { fails: 0, at: 0, until: 0 };
    try {
      const a = JSON.parse(read(PIN_KEYS.attempts));
      if (Number.isInteger(a?.fails) && a.fails > 0 && Number.isFinite(a.at) && Number.isFinite(a.until)) saved = a;
    } catch { /* damaged: start again */ }
    return unsaved && unsaved.fails >= saved.fails ? unsaved : saved; // the stricter of the two
  }
  function saveAttempts(a) { unsaved = write(PIN_KEYS.attempts, JSON.stringify(a)) ? null : a; }
  function clearAttempts() { unsaved = null; drop(PIN_KEYS.attempts); }

  function remaining() {
    let a = attempts();
    if (!a.until) { wait = null; return 0; }
    const t = now();
    const known = wait?.until === a.until;
    if (t < a.at) { // the clock was moved back: restart the wait from the corrected clock, not beyond it
      a = { ...a, at: t, until: t + (known ? Math.max(0, wait.end - mono()) : lockoutDelay(a.fails)) };
      saveAttempts(a);
      wait = { until: a.until, end: known ? wait.end : mono() + (a.until - t) };
    } else if (!known) wait = { until: a.until, end: mono() + Math.max(0, a.until - t) };
    return Math.max(0, a.until - t, wait.end - mono());
  }

  const refused = (reason) => ({ ok: false, reason, triesLeft: triesLeft(attempts().fails), waitMs: remaining() });

  async function verify(pin) {
    const raw = read(PIN_KEYS.pin);
    if (raw === null) return refused('none');
    if (remaining() > 0) return refused('locked');
    const before = attempts();
    const fails = before.fails + 1;
    const delay = lockoutDelay(fails);
    const t = now();
    saveAttempts({ fails, at: t, until: delay ? t + delay : 0 });
    try {
      const record = parsePinRecord(raw);
      if (record && await checkPin(pin, record, { crypto })) {
        clearAttempts();
        return { ok: true };
      }
    } catch {
      if (before.fails) saveAttempts(before); else clearAttempts();
      return refused('error');
    }
    return refused('wrong');
  }

  async function save(pin) {
    const text = JSON.stringify(await makePinRecord(pin, { iters, crypto }));
    if (!write(PIN_KEYS.pin, text)) throw err('PinNotSaved');
  }

  return {
    hasPin,
    /** Digits in the PIN, so the lock screen knows when it is complete. */
    length: () => parsePinRecord(read(PIN_KEYS.pin))?.len ?? OLD_LENGTH,
    remaining,
    verify,
    /** First PIN on this device. Throws InvalidPin, PinExists or PinNotSaved. */
    async set(pin) {
      if (!isPin(pin)) throw err('InvalidPin');
      if (hasPin()) throw err('PinExists');
      await save(pin);
      clearAttempts();
    },
    async change(current, next) {
      if (!isPin(next)) throw err('InvalidPin');
      const r = await verify(current);
      if (r.ok) await save(next);
      return r;
    },
    async remove(current) {
      const r = await verify(current);
      if (r.ok) drop(PIN_KEYS.pin);
      return r;
    },
    /** Forget everything about the PIN. Only after the local data has been erased. */
    clear() { unsaved = null; for (const k of Object.values(PIN_KEYS)) drop(k); },
    mode() { const m = read(PIN_KEYS.autoLock); return AUTO_LOCK_MODES.includes(m) ? m : DEFAULT_AUTO_LOCK; },
    setMode(m) {
      if (!AUTO_LOCK_MODES.includes(m)) throw err('InvalidMode');
      return write(PIN_KEYS.autoLock, m);
    },
  };
}

// ---------------------------------------------------------------- auto-lock
/** Pure decision. Times in ms on one clock; hiddenAt is null while the app is visible. */
export function shouldLock({ now, hiddenAt, lastActive, mode, hasPin }) {
  if (!hasPin || mode === 'never') return false;
  if (mode === 'hidden30') return hiddenAt != null && now - hiddenAt > HIDDEN_MS;
  return now - lastActive >= Number(mode) * 60e3;
}

/**
 * Drives shouldLock from page events. Elapsed time is taken on both the wall clock (runs during sleep)
 * and the monotonic clock (ignores clock changes): either one being due locks.
 *   hidden()/visible()  page visibility; hiding covers the app at once, returning locks BEFORE uncovering
 *   activity()          the user did something; true if that first touch found the app due and locked it
 *   reset()             after unlocking, or when the PIN or mode was changed here (counts as activity)
 *   rearm()             the PIN or mode was changed in another tab (does not)
 */
export function createAutoLock({ now, mono, hasPin, mode, isLocked, lock, cover, setTimeout, clearTimeout }) {
  const stamp = () => ({ wall: now(), mono: mono() });
  let active = stamp();
  let hiddenAt = null;
  let timer = null;

  function due() {
    const t = stamp();
    const m = mode();
    return ['wall', 'mono'].some((k) => shouldLock({ now: t[k], hiddenAt: hiddenAt?.[k] ?? null, lastActive: active[k], mode: m, hasPin: true })) && hasPin();
  }
  function arm() {
    clearTimeout(timer);
    timer = null;
    const m = mode();
    if (isLocked() || m === 'never' || !hasPin()) return;
    let wait;
    if (m === 'hidden30') {
      if (!hiddenAt) return;
      wait = HIDDEN_MS + 1 - (mono() - hiddenAt.mono);
    } else wait = Number(m) * 60e3 - (mono() - active.mono);
    timer = setTimeout(check, Math.max(0, wait));
  }
  function check() {
    if (isLocked()) return true;
    if (due()) { lock(); return true; }
    arm();
    return false;
  }
  return {
    check,
    hidden() {
      hiddenAt ??= stamp(); // visibilitychange and pagehide may both report the same departure
      if (hasPin() && !isLocked()) cover(true);
      arm();
    },
    visible() {
      if (!isLocked() && due()) lock();
      hiddenAt = null;
      cover(false);
      arm();
    },
    activity() {
      if (isLocked()) return false;
      if (due()) { lock(); return true; }
      active = stamp(); // the running timer re-arms itself from here when it fires
      return false;
    },
    reset() { active = stamp(); arm(); },
    rearm: arm,
  };
}
