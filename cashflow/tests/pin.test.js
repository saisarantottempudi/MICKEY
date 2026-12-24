// App PIN: hashing, persisted lockout, auto-lock decision and its timer controller (js/pin.js).
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PIN_KEYS, MIN_ITERS, isPin, isTrivialPin, makePinRecord, parsePinRecord, checkPin, equalBytes,
  lockoutDelay, triesLeft, waitText, shouldLock, createPinVault, createAutoLock, AUTO_LOCK_MODES, DEFAULT_AUTO_LOCK,
} from '../js/pin.js';
import { DEVICE_LOCAL_SETTINGS } from '../js/models.js';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';
import { validateBackup } from '../js/backup-validate.js';

const PIN = '482916';
const OTHER = '135790';
const S = 1000; const M = 60 * S;
const mem = () => {
  const m = new Map();
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
/** Separate wall and monotonic clocks, so clock changes can be simulated. */
const clocks = (t = Date.parse('2027-03-10T12:00:00Z')) => {
  const c = { wall: t, mono: 5000, pass(ms) { c.wall += ms; c.mono += ms; } };
  return c;
};
const vault = (storage = mem(), c = clocks()) => ({ storage, c, v: createPinVault({ storage, iters: 10, now: () => c.wall, mono: () => c.mono }) });
const fail = async (v, n = 1) => { let r; for (let i = 0; i < n; i++) r = await v.verify(OTHER); return r; };

// ---------------------------------------------------------------- format and hash
test('isPin: 4 to 8 ASCII digits', () => {
  for (const ok of ['1357', '13579', '000000', PIN, '1357902', '13579024']) assert.equal(isPin(ok), true, ok);
  for (const bad of ['', '135', '135790246', '12345a', ' 12345', '१२३४५६', 123456, null]) assert.equal(isPin(bad), false, String(bad));
});

test('isTrivialPin: repeats, runs up or down and repeated pairs/triples warn; others do not', () => {
  for (const p of ['000000', '111111', '123456', '012345', '654321', '121212', '123123', '0000', '4321', '1212', '12345678', '12341234', '7777777']) assert.equal(isTrivialPin(p), true, p);
  for (const p of [PIN, OTHER, '112358', '890123', '1357', '1231', '1231231']) assert.equal(isTrivialPin(p), false, p);
});

test('makePinRecord: {v, len, salt, iters, hash}, random 16-byte salt, never the PIN; checkPin verifies', async () => {
  const a = await makePinRecord(PIN, { iters: 10 });
  const b = await makePinRecord(PIN, { iters: 10 });
  assert.deepEqual(Object.keys(a).sort(), ['hash', 'iters', 'len', 'salt', 'v']);
  assert.equal(a.v, 1);
  assert.equal(a.len, 6);
  assert.equal(Buffer.from(a.salt, 'base64').length, 16);
  assert.equal(Buffer.from(a.hash, 'base64').length, 32);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
  assert.ok(!JSON.stringify(a).includes(PIN));
  assert.equal(await checkPin(PIN, a), true);
  assert.equal(await checkPin(OTHER, a), false);
});

test('the hash is standard PBKDF2-SHA-256 and the default work factor is at least 210000', async () => {
  const { pbkdf2Sync } = await import('node:crypto');
  assert.ok(MIN_ITERS >= 210000);
  const r = await makePinRecord(PIN);
  assert.equal(r.iters, MIN_ITERS);
  assert.equal(r.hash, pbkdf2Sync(PIN, Buffer.from(r.salt, 'base64'), r.iters, 32, 'sha256').toString('base64'));
});

test('equalBytes compares whole arrays', () => {
  const u = (...x) => Uint8Array.from(x);
  assert.equal(equalBytes(u(1, 2, 3), u(1, 2, 3)), true);
  assert.equal(equalBytes(u(1, 2, 3), u(9, 2, 3)), false);
  assert.equal(equalBytes(u(1, 2, 3), u(1, 2, 4)), false);
  assert.equal(equalBytes(u(1, 2), u(1, 2, 3)), false);
});

test('parsePinRecord: good record, or null for anything damaged', async () => {
  const r = await makePinRecord(PIN, { iters: 10 });
  assert.deepEqual(parsePinRecord(JSON.stringify(r)), r);
  for (const bad of [null, '', '{', '[]', 'null', JSON.stringify({ ...r, v: 2 }), JSON.stringify({ ...r, iters: 0 }), JSON.stringify({ ...r, len: 3 }), JSON.stringify({ ...r, len: 9 }), JSON.stringify({ ...r, len: '6' }),
    JSON.stringify({ ...r, iters: 1e12 }), JSON.stringify({ ...r, salt: '!!' }), JSON.stringify({ ...r, hash: 'AAAA' })]) assert.equal(parsePinRecord(bad), null, String(bad));
});

test('vault: every length from 4 to 8 works, length() follows it, and a record without a length means 6', async () => {
  for (const n of [4, 5, 6, 7, 8]) {
    const { v } = vault(); const pin = '13579024'.slice(0, n);
    await v.set(pin);
    assert.equal(v.length(), n);
    assert.equal((await v.verify(pin.slice(0, -1))).ok, false);
    assert.equal((await v.verify(pin)).ok, true);
  }
  const { v, storage } = vault();
  const { len, ...old } = await makePinRecord(PIN, { iters: 10 });
  assert.equal(len, 6);
  storage.setItem(PIN_KEYS.pin, JSON.stringify(old));
  assert.equal(v.length(), 6);
  assert.equal((await v.change(PIN, '1357')).ok, true, 'an older PIN still works and can be changed to a shorter one');
  assert.equal(v.length(), 4);
  assert.equal((await v.verify('1357')).ok, true);
});

// ---------------------------------------------------------------- lockout schedule
test('lockoutDelay: free for 4 wrong tries, then 30s, 1m, 5m, 15m, capped', () => {
  assert.deepEqual([0, 1, 4, 5, 6, 7, 8, 9, 100].map(lockoutDelay), [0, 0, 0, 30 * S, M, 5 * M, 15 * M, 15 * M, 15 * M]);
  assert.deepEqual([0, 1, 4, 5, 9].map(triesLeft), [5, 4, 1, 0, 0]);
});

test('waitText: seconds under a minute, minutes and seconds above, never "0 seconds" while waiting', () => {
  assert.equal(waitText(30 * S), '30 seconds');
  assert.equal(waitText(1), '1 second');
  assert.equal(waitText(60 * S), '1 minute');
  assert.equal(waitText(61 * S), '1 minute 1 second');
  assert.equal(waitText(15 * M), '15 minutes');
});

// ---------------------------------------------------------------- vault
test('vault: set, verify, change and remove; change/remove need the current PIN', async () => {
  const { v } = vault();
  assert.equal(v.hasPin(), false);
  await v.set(PIN);
  assert.equal(v.hasPin(), true);
  await assert.rejects(v.set(OTHER), /PinExists/);
  assert.equal((await v.verify(PIN)).ok, true);
  assert.equal((await v.change(OTHER, '204060')).ok, false);
  assert.equal((await v.verify(PIN)).ok, true, 'unchanged');
  assert.equal((await v.change(PIN, OTHER)).ok, true);
  assert.equal((await v.verify(OTHER)).ok, true);
  assert.equal((await v.remove(PIN)).ok, false);
  assert.equal(v.hasPin(), true);
  assert.equal((await v.remove(OTHER)).ok, true);
  assert.equal(v.hasPin(), false);
  await assert.rejects(v.set('12'), /InvalidPin/);
});

test('vault: wrong tries count down, the 5th starts a lockout that even the right PIN cannot pass', async () => {
  const { v, c } = vault();
  await v.set(PIN);
  assert.deepEqual(await fail(v), { ok: false, reason: 'wrong', triesLeft: 4, waitMs: 0 });
  assert.equal((await fail(v, 3)).triesLeft, 1);
  assert.deepEqual(await fail(v), { ok: false, reason: 'wrong', triesLeft: 0, waitMs: 30 * S });
  assert.equal(v.remaining(), 30 * S);
  assert.deepEqual(await v.verify(PIN), { ok: false, reason: 'locked', triesLeft: 0, waitMs: 30 * S });
  c.pass(29 * S);
  assert.equal(v.remaining(), S);
  c.pass(S);
  assert.equal(v.remaining(), 0);
  assert.equal((await fail(v)).waitMs, M);
  c.pass(M);
  assert.equal((await v.verify(PIN)).ok, true);
  assert.equal((await fail(v)).triesLeft, 4, 'success resets the count');
});

test('vault: the lockout survives a reload', async () => {
  const { v, storage, c } = vault();
  await v.set(PIN);
  await fail(v, 5);
  c.pass(10 * S);
  c.mono = 0; // new page: the monotonic clock starts again
  const again = vault(storage, c).v;
  assert.equal(again.remaining(), 20 * S);
  assert.equal((await again.verify(PIN)).reason, 'locked');
});

test('vault: moving the clock forward does not shorten a lockout in an open page; moving it back never extends past the delay', async () => {
  const { v, storage, c } = vault();
  await v.set(PIN);
  await fail(v, 5);
  c.wall += 60 * M;
  assert.equal(v.remaining(), 30 * S);
  c.mono += 30 * S;
  assert.equal(v.remaining(), 0);
  await fail(v); // 1 minute, stamped with the fast clock
  c.wall -= 24 * 60 * M; // corrected back a day, then a reload
  c.mono = 0;
  const again = vault(storage, c).v;
  assert.equal(again.remaining(), M);
  c.pass(M);
  assert.equal(again.remaining(), 0, 'counts down from the corrected clock');
});

test('vault: a try is counted before it is checked, so closing the page mid-check does not give a free try', async () => {
  const { v, storage } = vault();
  await v.set(PIN);
  const p = v.verify(OTHER);
  assert.equal(JSON.parse(storage.getItem(PIN_KEYS.attempts)).fails, 1);
  await p;
  const q = v.verify(PIN);
  assert.equal(JSON.parse(storage.getItem(PIN_KEYS.attempts)).fails, 2);
  await q;
  assert.equal(storage.getItem(PIN_KEYS.attempts), null);
});

test('vault: a crypto failure is reported without counting as a wrong try', async () => {
  const { v, storage } = vault();
  await v.set(PIN);
  const broken = createPinVault({ storage, iters: 10, crypto: { subtle: { importKey: async () => { throw new Error('nope'); } } } });
  assert.deepEqual(await broken.verify(PIN), { ok: false, reason: 'error', triesLeft: 5, waitMs: 0 });
  assert.equal((await fail(v)).triesLeft, 4);
});

test('vault: a damaged record stays locked (fails closed); clear() (after an erase) removes every PIN key', async () => {
  const { v, storage } = vault();
  storage.setItem(PIN_KEYS.pin, 'garbage');
  assert.equal(v.hasPin(), true);
  assert.equal((await v.verify(PIN)).ok, false);
  v.setMode('5');
  v.clear();
  assert.equal(storage.m.size, 0);
});

test('vault: storage that refuses to save makes set() fail and leaves no PIN', async () => {
  const storage = { ...mem(), setItem: () => { throw new Error('full'); } };
  await assert.rejects(createPinVault({ storage, iters: 10 }).set(PIN), /PinNotSaved/);
  const blocked = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.equal(createPinVault({ storage: blocked }).hasPin(), false);
});

test('vault: neither the PIN nor its hash reaches the console or an error', async () => {
  const seen = []; const orig = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { orig[k] = console[k]; console[k] = (...a) => seen.push(a.map(String).join(' ')); }
  try {
    const { v } = vault();
    await v.set(PIN); await fail(v, 5); await v.verify(PIN);
    await v.set(PIN).catch((e) => seen.push(e.message + e.stack));
  } finally { Object.assign(console, orig); }
  assert.ok(!seen.join('\n').includes(PIN));
  assert.ok(!seen.join('\n').includes(OTHER));
});

test('auto-lock mode: default, saved choice, unknown value falls back to the default', () => {
  const { v, storage } = vault();
  assert.equal(DEFAULT_AUTO_LOCK, 'hidden30');
  assert.deepEqual([...AUTO_LOCK_MODES], ['hidden30', '1', '5', '15', 'never']);
  assert.equal(v.mode(), 'hidden30');
  v.setMode('15');
  assert.equal(v.mode(), '15');
  storage.setItem(PIN_KEYS.autoLock, 'nonsense');
  assert.equal(v.mode(), 'hidden30');
  assert.throws(() => v.setMode('2'), /InvalidMode/);
});

// ---------------------------------------------------------------- shouldLock
test('shouldLock: hidden for more than 30s; idle minutes; never; no PIN', () => {
  const now = 1e9;
  const f = (o) => shouldLock({ now, hiddenAt: null, lastActive: now, mode: 'hidden30', hasPin: true, ...o });
  assert.equal(f({ hiddenAt: now - 30 * S }), false);
  assert.equal(f({ hiddenAt: now - 30 * S - 1 }), true);
  assert.equal(f({ lastActive: now - 60 * M }), false, 'idle but visible: not in this mode');
  assert.equal(f({ mode: '1', lastActive: now - M + 1 }), false);
  assert.equal(f({ mode: '1', lastActive: now - M }), true);
  assert.equal(f({ mode: '5', lastActive: now - 4 * M, hiddenAt: now - 4 * M }), false);
  assert.equal(f({ mode: '15', lastActive: now - 15 * M, hiddenAt: now - 14 * M }), true);
  assert.equal(f({ mode: 'never', lastActive: 0, hiddenAt: 0 }), false);
  assert.equal(f({ hasPin: false, hiddenAt: 0 }), false);
  assert.equal(f({ mode: '1', hasPin: false, lastActive: 0 }), false);
});

// ---------------------------------------------------------------- auto-lock controller (fake timers)
function rig({ mode = 'hidden30', hasPin = true } = {}) {
  const c = clocks(); const log = [];
  const r = { c, log, mode, hasPin, locked: false, timers: [], id: 0 };
  r.auto = createAutoLock({
    now: () => c.wall, mono: () => c.mono, hasPin: () => r.hasPin, mode: () => r.mode, isLocked: () => r.locked,
    lock: () => { r.locked = true; log.push('lock'); }, cover: (on) => log.push(on ? 'cover' : 'uncover'),
    setTimeout: (fn, ms) => { r.timers.push({ id: ++r.id, at: c.mono + ms, fn }); return r.id; },
    clearTimeout: (id) => { r.timers = r.timers.filter((t) => t.id !== id); },
  });
  r.run = (ms) => { // advance, firing due timers in order
    const end = c.mono + ms;
    for (;;) {
      const t = r.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!t) break;
      r.timers = r.timers.filter((x) => x !== t);
      c.pass(Math.max(0, t.at - c.mono));
      t.fn();
    }
    c.pass(end - c.mono);
  };
  r.auto.reset();
  return r;
}

test('auto-lock: hiding covers at once; a short absence uncovers without locking', () => {
  const r = rig();
  r.auto.hidden();
  assert.deepEqual(r.log, ['cover']);
  r.run(20 * S);
  r.auto.visible();
  assert.deepEqual(r.log, ['cover', 'uncover']);
  r.run(60 * M);
  assert.equal(r.locked, false);
});

test('auto-lock: hidden past 30s locks in the background; if timers were frozen, on return, before uncovering', () => {
  const a = rig();
  a.auto.hidden(); a.run(31 * S);
  assert.deepEqual(a.log, ['cover', 'lock']);
  const b = rig();
  b.auto.hidden(); b.c.pass(5 * M); b.auto.visible();
  assert.deepEqual(b.log, ['cover', 'lock', 'uncover']);
});

test('auto-lock: a clock moved back while hidden does not avoid the lock', () => {
  const r = rig();
  r.auto.hidden(); r.c.mono += M; r.c.wall -= 60 * M; r.auto.visible();
  assert.equal(r.locked, true);
});

test('auto-lock: idle minutes count from the last activity', () => {
  const r = rig({ mode: '1' });
  r.run(50 * S);
  assert.equal(r.auto.activity(), false);
  r.run(50 * S);
  assert.equal(r.locked, false);
  r.run(11 * S);
  assert.equal(r.locked, true);
});

test('auto-lock: the first touch after the device slept locks instead of counting as activity', () => {
  const r = rig({ mode: '5' });
  r.c.pass(6 * M); // asleep: no timer ran
  assert.equal(r.auto.activity(), true);
  assert.deepEqual(r.log, ['lock']);
});

test('auto-lock: no PIN means no cover, no timer, no lock', () => {
  const r = rig({ hasPin: false, mode: '1' });
  r.auto.hidden(); r.run(60 * M); r.auto.visible();
  assert.equal(r.log.includes('cover'), false);
  assert.equal(r.locked, false);
  assert.equal(r.timers.length, 0);
});

test('auto-lock: "never" still covers in the background but does not lock', () => {
  const r = rig({ mode: 'never' });
  r.auto.hidden(); r.run(60 * M); r.auto.visible();
  assert.deepEqual(r.log, ['cover', 'uncover']);
});

// ---------------------------------------------------------------- device-local only
test('PIN data never leaves the device: not exported, not queued for sync, dropped from a backup or remote row', async () => {
  const storage = mem();
  const { v } = vault(storage);
  await v.set(PIN);
  await fail(v);
  const store = await createStore(await openDb(`pin-${Math.random()}`));
  await store.setSetting('theme', 'dark');
  const text = typeof store.exportJson() === 'string' ? store.exportJson() : JSON.stringify(await store.exportJson());
  const rec = JSON.parse(storage.getItem(PIN_KEYS.pin));
  for (const secret of [rec.hash, rec.salt, ...Object.values(PIN_KEYS), ...['pin', 'pinAttempts', 'pinAutoLock'].map((k) => `"${k}"`)]) assert.ok(!text.includes(secret), secret);
  // Even if something wrote them as settings, the shared device-local list keeps them out.
  for (const id of ['pin', 'pinAttempts', 'pinAutoLock']) {
    assert.ok(DEVICE_LOCAL_SETTINGS.includes(id), id);
    await store.setSetting(id, 'x');
    assert.equal((await store.outbox()).some((o) => o.recordId === id), false);
    await store.applyRemoteMany('settings', [{ id, value: 'remote', updatedAt: '2099-01-01T00:00:00.000Z' }]);
    assert.notEqual(store.state.settings[id], 'remote');
  }
  const out = JSON.parse(await store.exportJson());
  assert.equal(out.settings.some((s) => s.id.startsWith('pin')), false);
  const back = validateBackup(JSON.stringify({ ...out, settings: [...out.settings, { id: 'pin', value: 'x' }] }));
  assert.equal(back.ok, true, JSON.stringify(back.errors));
  assert.equal(back.backup.settings.some((s) => s.id === 'pin'), false);
});

// ---------------------------------------------------------------- review fixes
/** Storage that works until frozen; then every write throws (quota, policy) while reads still work. */
const freezable = () => {
  const s = mem(); const set = s.setItem;
  s.frozen = false;
  s.setItem = (k, v) => { if (s.frozen) throw new Error('QuotaExceededError'); set(k, v); };
  return s;
};

test('vault: when the try count cannot be saved it is kept in memory, so the lockout still starts at the 5th try', async () => {
  const { v, storage, c } = vault(freezable());
  await v.set(PIN);
  storage.frozen = true;
  const got = [];
  for (let i = 0; i < 7; i++) got.push(await v.verify(OTHER));
  assert.deepEqual(got.map((r) => r.reason), ['wrong', 'wrong', 'wrong', 'wrong', 'wrong', 'locked', 'locked']);
  assert.equal(got[4].waitMs, 30 * S);
  assert.equal((await v.verify(PIN)).reason, 'locked');
  c.pass(30 * S);
  assert.equal((await fail(v)).waitMs, M, 'the schedule goes on');
  c.pass(M);
  assert.equal((await v.verify(PIN)).ok, true, 'the owner can still get in');
  assert.equal((await fail(v)).triesLeft, 4, 'and success resets the memory count');
});

test('vault: unsaved tries add to the saved ones; a crypto error gives an unsaved try back', async () => {
  const { v, storage } = vault(freezable());
  await v.set(PIN);
  await fail(v, 3);
  storage.frozen = true;
  assert.equal((await fail(v)).triesLeft, 1);
  let broken = true;
  const subtle = { importKey: (...a) => { if (broken) throw new Error('nope'); return crypto.subtle.importKey(...a); }, deriveBits: (...a) => crypto.subtle.deriveBits(...a) };
  const w = createPinVault({ storage, iters: 10, crypto: { subtle } });
  assert.deepEqual([(await w.verify(OTHER)).reason, (await w.verify(OTHER)).triesLeft], ['error', 2]);
  broken = false;
  assert.equal((await w.verify(OTHER)).triesLeft, 1);
});

test('auto-lock: rearm() (PIN or mode changed in another tab) follows the new mode without counting as activity', () => {
  const r = rig({ mode: '5' });
  r.run(50 * S);
  r.mode = '1';
  r.auto.rearm();
  r.run(9 * S);
  assert.equal(r.locked, false);
  r.run(2 * S);
  assert.equal(r.locked, true, 'one minute from the last real activity');
});

test('auto-lock: a second hidden signal (visibilitychange, then pagehide) keeps the first time', () => {
  const r = rig();
  r.auto.hidden(); r.c.pass(20 * S); r.auto.hidden(); r.c.pass(11 * S); r.auto.visible();
  assert.equal(r.locked, true);
});
