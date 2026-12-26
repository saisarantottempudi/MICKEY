// js/ui/lock.js against a minimal fake document: what is in the page while locked, and page events.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { FakeNode, installFakeDom, ev } from './fake-dom.js';
import { createPinVault, PIN_KEYS } from '../js/pin.js';

const PIN = '482916';
let dom; let lock; let app; let script; let unlocks; let wall; let mono;
const { createLock } = await (async () => { installFakeDom(); return import('../js/ui/lock.js'); })();
const { openSheet, toast, setOverlayHost } = await import('../js/ui/dom.js');

const inBody = (n) => document.body.contains(n);
const key = (k) => window.dispatchEvent(ev('keydown', { key: k }));
const wrap = (sel) => document.querySelector(sel);
// Waits on the real clock: a count of turns runs out too soon on a slow machine.
const until = async (ok) => { const end = performance.now() + 5000; while (!ok() && performance.now() < end) await new Promise((r) => setImmediate(r)); assert.ok(ok(), 'timed out'); };
const seen = (state) => { document.visibilityState = state; document.dispatchEvent(ev('visibilitychange')); };

beforeEach(async () => {
  dom = installFakeDom();
  setOverlayHost(null);
  mock.timers.enable({ apis: ['setTimeout'] });
  wall = 1e12; mono = 1000; unlocks = 0;
  mock.method(Date, 'now', () => wall);
  mock.method(performance, 'now', () => mono);
  await createPinVault({ iters: 10 }).set(PIN);
  app = new FakeNode('div'); app.setAttribute('id', 'app');
  const main = new FakeNode('main'); main.setAttribute('id', 'main'); app.append(main);
  script = new FakeNode('script');
  dom.body.append(app, script);
  lock = createLock({ getStore: () => null, getSync: () => null, onUnlock: () => { unlocks++; } });
});
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });
const enter = async (pin) => { for (const d of pin) key(d); await until(() => !lock.locked()); };
const pass = (ms) => { wall += ms; mono += ms; };

test('locked at start: the app is not in the page, only the lock screen (and scripts)', async () => {
  document.title = 'Accounts · Cashflow';
  lock.start();
  assert.equal(lock.locked(), true);
  assert.equal(inBody(app), false);
  assert.deepEqual(document.body.children.map((n) => n.tagName), ['MAIN', 'SCRIPT']);
  assert.ok(document.body.children[0].classList.contains('lock-root'));
  assert.equal(document.title, 'MICKEY');
  assert.equal(wrap('.lock-name').textContent, 'MICKEY');
  await enter(PIN);
  assert.equal(inBody(app), true);
  assert.equal(wrap('.lock-root'), null);
  assert.equal(unlocks, 1);
});

test('app, open sheets and toasts leave the page on lock, new ones stay out of it, all return on unlock', async () => {
  const pin = localStorage.getItem(PIN_KEYS.pin);
  localStorage.removeItem(PIN_KEYS.pin);
  lock.start();
  localStorage.setItem(PIN_KEYS.pin, pin);
  const draft = new FakeNode('input'); draft.value = '12.34';
  openSheet(draft, { title: 'Add' });
  toast('Saved');
  assert.ok(wrap('.sheet') && wrap('.toast'));
  lock.lockNow();
  toast('While locked');
  assert.deepEqual([inBody(app), inBody(draft), document.querySelector('.sheet'), document.querySelector('.toast')], [false, false, null, null]);
  await enter(PIN);
  assert.deepEqual([inBody(app), inBody(draft), draft.value], [true, true, '12.34']);
  assert.match(document.body.textContent, /While locked/);
});

test('the dots follow the PIN length and the last digit submits; a length changed in another tab is picked up', async () => {
  const other = createPinVault({ iters: 10 });
  await other.change(PIN, '1357');
  lock.start();
  const dots = () => wrap('.lock-dots');
  assert.equal(dots().children.length, 4);
  for (const d of '135') key(d);
  assert.equal(dots().getAttribute('aria-label'), '3 of 4 digits entered');
  await other.change('1357', '13579024');
  window.dispatchEvent(ev('storage', { key: PIN_KEYS.pin }));
  assert.equal(dots().children.length, 8);
  assert.equal(dots().getAttribute('aria-label'), '0 of 8 digits entered');
  await enter('13579024');
  assert.equal(inBody(app), true);
});

test('a key pressed while locked never reaches the app', () => {
  lock.start();
  let got = 0;
  window.addEventListener('keydown', () => { got++; });
  key('Escape');
  assert.equal(got, 0);
});

test('hiding covers the page; pagehide and a back/forward-cache return count too', async () => {
  lock.start(); await enter(PIN);
  seen('hidden');
  assert.ok(wrap('.lock-cover'));
  seen('visible');
  assert.equal(wrap('.lock-cover'), null);
  window.dispatchEvent(ev('pagehide', { persisted: true }));
  assert.ok(wrap('.lock-cover'), 'covered by pagehide alone');
  pass(31e3);
  window.dispatchEvent(ev('pageshow', { persisted: true }));
  assert.equal(lock.locked(), true);
  assert.equal(wrap('.lock-cover'), null);
  await enter(PIN);
  window.dispatchEvent(ev('pageshow', { persisted: false }));
  assert.equal(lock.locked(), false);
});

test('storage events: another tab\'s wrong try does not postpone the idle lock; a mode change applies from the last activity', async () => {
  localStorage.setItem(PIN_KEYS.autoLock, '1');
  lock.start(); await enter(PIN);
  pass(50e3);
  window.dispatchEvent(ev('storage', { key: PIN_KEYS.attempts }));
  window.dispatchEvent(ev('storage', { key: PIN_KEYS.autoLock }));
  pass(10e3);
  window.dispatchEvent(ev('pointerdown'));
  assert.equal(lock.locked(), true, 'a minute since the last activity in this tab');
});

test('storage events: a PIN removed in another tab restarts a locked tab', () => {
  lock.start();
  localStorage.removeItem(PIN_KEYS.pin);
  window.dispatchEvent(ev('storage', { key: PIN_KEYS.pin }));
  assert.equal(dom.location.reloads, 1);
});

test('Forgot PIN erases the device and starts again on the launcher, not inside a module', async () => {
  const went = [];
  Object.defineProperty(globalThis, 'history', { configurable: true, value: { replaceState: (_s, _t, url) => went.push(url) } });
  let erased = 0;
  lock = createLock({ getStore: () => ({ eraseAll: async () => { erased++; } }), getSync: () => null, onUnlock: () => {} });
  lock.start();
  mock.timers.tick(400); mono += 400;
  wrap('.lock-link').dispatchEvent(ev('click'));
  assert.match(wrap('.lock-panel').textContent, /erase everything MICKEY keeps on this device/);
  wrap('#lock-erase').value = 'ERASE';
  wrap('.lock-panel').dispatchEvent(ev('submit'));
  await until(() => dom.location.reloads === 1);
  assert.deepEqual([erased, went, localStorage.getItem(PIN_KEYS.pin)], [1, ['#/'], null]);
});
