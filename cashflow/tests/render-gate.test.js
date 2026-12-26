// The router's render gate: nothing is built or committed while the app is locked (js/render-gate.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRenderGate } from '../js/render-gate.js';

function rig() {
  const r = { name: 'home', locked: false, loads: [], commits: [], errors: [] };
  r.render = createRenderGate({
    route: () => r.name, isLocked: () => r.locked,
    loadView: (name) => new Promise((resolve, reject) => r.loads.push({ name, resolve: () => resolve(`mod:${name}`), reject })),
    commit: (...a) => r.commits.push(a), onError: (e) => r.errors.push(e.message),
  });
  return r;
}

test('unlocked: loads the current route and commits it with its options', async () => {
  const r = rig();
  const p = r.render({ focus: true }); r.loads[0].resolve(); await p;
  assert.deepEqual(r.commits, [['home', 'mod:home', { focus: true }]]);
});

test('locked: nothing is loaded or committed', async () => {
  const r = rig();
  r.locked = true;
  await r.render();
  assert.deepEqual([r.loads.length, r.commits.length], [0, 0]);
});

test('a lock that lands while the view is still loading stops the commit; unlocking renders the current route', async () => {
  const r = rig();
  const p = r.render();
  r.locked = true;
  r.loads[0].resolve(); await p;
  assert.deepEqual(r.commits, []);
  r.name = 'accounts'; await r.render(); // route changed while locked
  assert.deepEqual(r.commits, []);
  r.locked = false;
  const q = r.render(); r.loads[1].resolve(); await q;
  assert.deepEqual(r.commits.map((c) => c[0]), ['accounts']);
});

test('only the newest render commits, even if an older load finishes last', async () => {
  const r = rig();
  const a = r.render(); r.name = 'goals'; const b = r.render();
  r.loads[1].resolve(); await b; r.loads[0].resolve(); await a;
  assert.deepEqual(r.commits.map((c) => c[0]), ['goals']);
});

test('a failure is reported, never an unhandled rejection', async () => {
  const r = rig();
  const p = r.render(); r.loads[0].reject(new Error('boom')); await p;
  assert.deepEqual(r.errors, ['boom']);
});

test('a view that is busy (a drag) puts off redraws, not navigation, and gets a way to redraw later', async () => {
  const commits = [];
  let again = null;
  const mod = { hold: (redraw) => { again = redraw; return busy; } };
  let busy = true;
  const render = createRenderGate({ route: () => 'todos', isLocked: () => false, loadView: async () => mod, commit: (name, _m, o) => commits.push([name, o]), onError: (e) => { throw e; } });
  await render();
  assert.deepEqual(commits, []);
  busy = false;
  await again();
  assert.deepEqual(commits, [['todos', {}]]);
  busy = true;
  await render({ focus: true });
  assert.equal(commits.length, 2);
});
