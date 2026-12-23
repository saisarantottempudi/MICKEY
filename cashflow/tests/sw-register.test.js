import { test } from 'node:test';
import assert from 'node:assert/strict';
import { swAllowed, registerSW } from '../js/sw-register.js';

test('swAllowed: off-localhost always; localhost only with ?sw=1', () => {
  assert.equal(swAllowed({ hostname: 'example.github.io', search: '' }), true);
  assert.equal(swAllowed({ hostname: 'localhost', search: '' }), false);
  assert.equal(swAllowed({ hostname: '127.0.0.1', search: '?x=1' }), false);
  assert.equal(swAllowed({ hostname: '[::1]', search: '' }), false);
  assert.equal(swAllowed({ hostname: 'localhost', search: '?sw=1' }), true);
  assert.equal(swAllowed({ hostname: '127.0.0.1', search: '?a=b&sw=1' }), true);
  assert.equal(swAllowed({ hostname: 'localhost', search: '?sw=0' }), false);
});

class Target {
  constructor() { this.l = {}; }
  addEventListener(t, f) { (this.l[t] ??= []).push(f); }
  emit(t) { for (const f of this.l[t] ?? []) f(); }
}
function fakes({ controller = null, waiting = null } = {}) {
  const reg = new Target();
  reg.waiting = waiting;
  reg.installing = null;
  reg.update = () => { reg.updates = (reg.updates ?? 0) + 1; };
  const sw = new Target();
  sw.controller = controller;
  sw.register = async (url) => { sw.url = url; return reg; };
  return { reg, sw };
}
const worker = () => Object.assign(new Target(), { state: 'installing', posted: [], postMessage(m) { this.posted.push(m); } });
const loc = { hostname: 'example.org', search: '' };

test('registerSW: not allowed -> no registration', async () => {
  const { sw } = fakes();
  assert.equal(await registerSW({ sw, loc: { hostname: 'localhost', search: '' }, onUpdate() {} }), null);
  assert.equal(sw.url, undefined);
  assert.equal(await registerSW({ sw: undefined, loc, onUpdate() {} }), null);
});

test('registerSW: first install (no controller) never prompts or reloads', async () => {
  const { sw, reg } = fakes();
  let prompts = 0; let reloads = 0;
  await registerSW({ sw, loc, onUpdate: () => prompts++, reload: () => reloads++ });
  assert.equal(sw.url, 'sw.js');
  const w = worker(); reg.installing = w; reg.emit('updatefound');
  w.state = 'installed'; w.emit('statechange');
  sw.controller = w; sw.emit('controllerchange');
  assert.equal(prompts, 0);
  assert.equal(reloads, 0);
});

test('registerSW: a new worker installed under a controller prompts; accepting skips waiting, then reloads once', async () => {
  const { sw, reg } = fakes({ controller: {} });
  let accept; let reloads = 0;
  await registerSW({ sw, loc, onUpdate: (a) => { accept = a; }, reload: () => reloads++ });
  const w = worker(); reg.installing = w; reg.emit('updatefound');
  w.state = 'installed'; w.emit('statechange');
  assert.equal(typeof accept, 'function');
  accept();
  assert.deepEqual(w.posted, [{ type: 'SKIP_WAITING' }]);
  sw.emit('controllerchange'); sw.emit('controllerchange');
  assert.equal(reloads, 1);
});

test('registerSW: an already-waiting worker prompts immediately', async () => {
  const w = worker(); w.state = 'installed';
  const { sw } = fakes({ controller: {}, waiting: w });
  let prompted = false;
  await registerSW({ sw, loc, onUpdate: () => { prompted = true; } });
  assert.equal(prompted, true);
});

test('registerSW: returning to the app checks for an update', async () => {
  const { sw, reg } = fakes();
  const doc = Object.assign(new Target(), { visibilityState: 'visible' });
  await registerSW({ sw, loc, onUpdate() {}, doc });
  doc.emit('visibilitychange');
  doc.visibilityState = 'hidden'; doc.emit('visibilitychange');
  assert.equal(reg.updates, 1);
});

test('registerSW: registration failure resolves null (never throws into boot)', async () => {
  const { sw } = fakes();
  sw.register = async () => { throw new Error('blocked'); };
  assert.equal(await registerSW({ sw, loc, onUpdate() {} }), null);
});

test('registerSW: a page that did the first install still reloads after a later update takes over', async () => {
  const { sw, reg } = fakes();
  let accept; let reloads = 0;
  await registerSW({ sw, loc, onUpdate: (a) => { accept = a; }, reload: () => reloads++ });
  sw.controller = {}; sw.emit('controllerchange'); // first install claims the page
  assert.equal(reloads, 0);
  const w = worker(); reg.installing = w; reg.emit('updatefound');
  w.state = 'installed'; w.emit('statechange');
  accept();
  sw.emit('controllerchange');
  assert.equal(reloads, 1);
});

test('registerSW: only the tab that accepted reloads; other tabs get a non-reloading notice', async () => {
  // Tab B: saw the update but did not accept; tab A accepted elsewhere.
  const { sw, reg } = fakes({ controller: {} });
  let reloads = 0; const notices = [];
  await registerSW({ sw, loc, onUpdate() {}, onUpdated: (reloadNow) => notices.push(reloadNow), reload: () => reloads++ });
  const w = worker(); reg.installing = w; reg.emit('updatefound');
  w.state = 'installed'; w.emit('statechange');
  sw.emit('controllerchange');
  assert.equal(reloads, 0, 'tab B must not reload mid-edit');
  assert.equal(notices.length, 1);
  notices[0]();
  assert.equal(reloads, 1, 'the notice Reload button reloads');
  sw.emit('controllerchange');
  assert.equal(notices.length, 1, 'no duplicate notices');
});

test('registerSW: a dismissed/missed prompt comes back on return to the app, never stacked', async () => {
  const { sw, reg } = fakes({ controller: {} });
  const doc = Object.assign(new Target(), { visibilityState: 'visible' });
  let prompts = 0;
  await registerSW({ sw, loc, doc, onUpdate: () => prompts++ });
  const w = worker(); reg.installing = w; reg.emit('updatefound');
  w.state = 'installed'; w.emit('statechange');
  assert.equal(prompts, 1);
  reg.waiting = w;
  doc.emit('visibilitychange'); // still visible, same return: counts as a return
  assert.equal(prompts, 2);
  doc.visibilityState = 'hidden'; doc.emit('visibilitychange');
  assert.equal(prompts, 2);
  doc.visibilityState = 'visible'; doc.emit('visibilitychange');
  assert.equal(prompts, 3);
  reg.waiting = null;
  doc.visibilityState = 'hidden'; doc.emit('visibilitychange');
  doc.visibilityState = 'visible'; doc.emit('visibilitychange');
  assert.equal(prompts, 3, 'no prompt once nothing is waiting');
});
