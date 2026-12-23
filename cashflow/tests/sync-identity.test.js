// Fix round 3: a tab never syncs as a user it didn't confirm; erase can't race a sync; push reconcile
// refuses far-future rows; a failing Web Locks call is reported. Fake client + in-memory backend only.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';
import { OWNER_KEY, eraseThisDevice } from '../js/sync.js';
import { SESSION_KEY } from '../js/supabase-lite.js';
import { EMAIL, EMAIL_B, PW, acct, backendWithUser, device, memStorage, later } from './sync-helpers.js';

const storageEvent = (key) => Object.assign(new Event('storage'), { key });

async function tabsAsA(opts = {}) {
  const backend = backendWithUser();
  const uidB = backend.addUser(EMAIL_B, PW);
  const dbName = `id-${Math.random()}`;
  const storage = memStorage();
  const t1 = await device(backend, { dbName, storage, ...opts.t1 });
  const uidA = t1.client.session().userId;
  await t1.store.addAccount(acct({ name: 'A data' }));
  await t1.sync.push();
  const t2 = await device(backend, { dbName, storage, signedIn: false, ...opts.t2 });
  return { backend, storage, dbName, t1, t2, uidA, uidB };
}
const rowsOf = (backend, uid) => [...backend.tables.accounts.values()].filter((r) => r.user_id === uid);

// ---------------------------------------------------------------- 2a: stale per-tab identity
test('a tab confirmed as A stops (pushes nothing) once another tab signs in as B; B is still asked first', async () => {
  const { backend, storage, t1, t2, uidB } = await tabsAsA();
  t1.sync.start();
  const r = await t2.sync.signIn(EMAIL_B, PW);
  assert.equal(r.needsConfirm, true);
  assert.equal(r.foreign, true, 'B is asked about A\'s data on this device');
  const before = t1.client.reqs('upsert').length;
  await t1.store.addAccount(acct({ name: 'A edit after B signed in elsewhere' }));
  await t1.sync.syncNow();
  t1.env.fire(1500);
  await later(5);
  assert.equal(t1.client.reqs('upsert').length, before, 'tab 1 sent nothing');
  assert.equal(t1.sync.info().signedIn, false);
  assert.equal(t1.sync.status(), 'offline');
  assert.equal(t1.env.timers.size, 0, 'tab 1 stopped its timers');
  assert.deepEqual(rowsOf(backend, uidB), [], 'nothing of A reached B');
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).id, uidB, 'tab 1 did not clear B\'s session');
  assert.equal(t2.client.reqs('select').length + t2.client.reqs('upsert').length, 0, 'tab 2 syncs nothing until B answers');
});

test('signedIn() is false as soon as the stored session is another user\'s, even before any event or request', async () => {
  const { t1, t2 } = await tabsAsA();
  await t2.sync.signIn(EMAIL_B, PW);
  assert.equal(t1.sync.info().signedIn, false);
  assert.equal(t1.sync.signedIn(), false);
});

test('identity re-checked after every await even if a request were served (client not enforcing uid)', async () => {
  const { backend, storage, t1, uidB } = await tabsAsA();
  t1.client.ignoreUid = true;
  backend.upsert(uidB, 'accounts', [{ id: 'b-only', data: { id: 'b-only', ...acct({ name: 'B only' }) }, updated_at: new Date().toISOString(), deleted_at: null }]);
  await t1.store.addAccount(acct({ name: 'queued A edit' }));
  t1.client.hooks.before = (kind, table) => {
    if (kind === 'select' && table === 'accounts') storage.setItem(SESSION_KEY, JSON.stringify({ id: uidB, email: EMAIL_B }));
  };
  await t1.sync.syncNow();
  assert.equal(t1.store.getRecord('accounts', 'b-only'), null);
  assert.equal(rowsOf(backend, uidB).length, 1);
  assert.equal(t1.client.reqs('upsert').length, 1, 'only the first push (before the swap)');
});

test('a session error while another user is stored never signs that user out', async () => {
  const { storage, t1, uidB } = await tabsAsA();
  await t1.store.addAccount(acct({ name: 'x' }));
  t1.client.ignoreUid = true;
  t1.client.hooks.before = (kind) => {
    if (kind !== 'upsert') return;
    storage.setItem(SESSION_KEY, JSON.stringify({ id: uidB, email: EMAIL_B }));
    throw Object.assign(new Error('expired'), { code: 'session' });
  };
  await t1.sync.push();
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).id, uidB);
  assert.equal(t1.sync.info().signedIn, false);
});

test('"Erase this device first" waits for another tab\'s in-flight sync (cross-tab lock)', async () => {
  const order = [];
  let queue = Promise.resolve();
  const locks = { request(name, fn) { const p = queue.then(() => fn()); queue = p.catch(() => {}); return p; } };
  const { storage, dbName, backend } = await tabsAsA();
  const t2 = await device(backend, { dbName, storage, signedIn: false, locks });
  await t2.sync.resume();
  let release;
  const gate = new Promise((r) => { release = r; });
  t2.client.hooks.before = async (kind) => { if (kind === 'select') { order.push('sync request'); await gate; } };
  const pulling = t2.sync.pull();
  await later(2);
  const t3 = await device(backend, { dbName, storage, signedIn: false, locks });
  const realErase = t3.store.eraseAll;
  t3.store.eraseAll = async () => { order.push('eraseAll'); return realErase(); };
  storage.removeItem(SESSION_KEY); // signing in as B below replaces A's session anyway
  const r = await t3.sync.signIn(EMAIL_B, PW);
  assert.equal(r.foreign, true);
  const erasing = t3.sync.confirmEraseFirst();
  await later(5);
  assert.deepEqual(order, ['sync request']);
  release();
  await Promise.all([pulling, erasing]);
  assert.ok(order.includes('eraseAll'));
  assert.equal(t3.store.state.accounts.length, 0);
});

test('the storage event stops a stale tab at once (no request needed)', async () => {
  const { t1, t2 } = await tabsAsA();
  t1.sync.start();
  let notified = 0;
  t1.sync.subscribe(() => notified++);
  await t2.sync.signIn(EMAIL_B, PW);
  t1.env.win.dispatchEvent(storageEvent(SESSION_KEY));
  assert.equal(t1.sync.info().signedIn, false);
  assert.equal(t1.env.timers.size, 0);
  assert.ok(notified >= 1);
  // An unrelated key changing does nothing to a tab that is still valid.
  const { t1: other } = await tabsAsA();
  other.sync.start();
  other.env.win.dispatchEvent(storageEvent('cashflow.lastAccount'));
  assert.equal(other.sync.info().signedIn, true);
});

test('owner marker changed by another tab (erase-first as B) also stops tab 1', async () => {
  const { storage, t1, uidB } = await tabsAsA();
  t1.sync.start();
  storage.setItem(OWNER_KEY, JSON.stringify({ origin: t1.client.origin, userId: uidB }));
  t1.env.win.dispatchEvent(storageEvent(OWNER_KEY));
  assert.equal(t1.sync.info().signedIn, false);
});

test('session swapped to B while a sync is in flight: no further request runs as B, nothing is applied or pushed', async () => {
  const { backend, storage, t1, uidA, uidB } = await tabsAsA();
  backend.upsert(uidB, 'accounts', [{ id: 'b-only', data: { id: 'b-only', ...acct({ name: 'B only' }) }, updated_at: new Date().toISOString(), deleted_at: null }]);
  await t1.store.addAccount(acct({ name: 'queued A edit' }));
  t1.client.hooks.before = (kind, table) => {
    if (kind === 'select' && table === 'accounts') storage.setItem(SESSION_KEY, JSON.stringify({ id: uidB, email: EMAIL_B }));
  };
  await t1.sync.syncNow();
  assert.equal(t1.store.getRecord('accounts', 'b-only'), null, 'B\'s rows never applied to A\'s device');
  assert.equal(rowsOf(backend, uidB).length, 1, 'nothing of A pushed to B');
  assert.equal(rowsOf(backend, uidA).length, 1);
  assert.equal(t1.sync.info().signedIn, false);
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).id, uidB, 'B\'s session left alone');
  const data = t1.client.calls.filter((c) => ['select', 'upsert', 'selectIds', 'count'].includes(c.kind));
  assert.ok(data.length > 0 && data.every((c) => c.uid === uidA), 'every data call carried A\'s uid');
});

test('ending a session never signs out a different user that another tab stored meanwhile', async () => {
  const { storage, t1, uidB } = await tabsAsA();
  storage.setItem(SESSION_KEY, JSON.stringify({ id: uidB, email: EMAIL_B }));
  await t1.sync.signOut();
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).id, uidB);
});

// ---------------------------------------------------------------- 2b: erase vs sync
test('store: an erase in another tab makes this tab\'s remote applies and server copies fail (generation in IndexedDB)', async () => {
  const dbName = `gen-${Math.random()}`;
  const s1 = await createStore(await openDb(dbName));
  const s2 = await createStore(await openDb(dbName));
  const g = await s2.eraseGeneration();
  await s1.eraseAll();
  const rec = { id: 'x', ...acct(), updatedAt: new Date().toISOString() };
  await assert.rejects(s2.applyRemoteMany('accounts', [rec], { eraseGen: g }), (e) => e.code === 'Erased');
  await assert.rejects(s2.applyServerCopies('accounts', [{ rec, sentUpdatedAt: rec.updatedAt }], { eraseGen: g }), (e) => e.code === 'Erased');
  const fresh = await createStore(await openDb(dbName));
  assert.equal(fresh.getRecord('accounts', 'x'), null);
  assert.equal(await s2.applyRemoteMany('accounts', [rec], { eraseGen: await s2.eraseGeneration() }), 1, 'the current generation still applies');
});

test('erase in tab 1 while tab 2 is mid-pull (no Web Locks): nothing is resurrected, no cursor written', async () => {
  const { backend, storage, dbName, t1, uidA } = await tabsAsA();
  for (let i = 0; i < 3; i++) backend.upsert(uidA, 'accounts', [{ id: `cloud-${i}`, data: { id: `cloud-${i}`, ...acct({ name: `Cloud ${i}` }) }, updated_at: new Date().toISOString(), deleted_at: null }]);
  const t2 = await device(backend, { dbName, storage, signedIn: false });
  await t2.sync.resume();
  let erased;
  t2.client.hooks.before = async (kind, table) => {
    if (kind === 'select' && table === 'accounts' && !erased) erased = eraseThisDevice(t1.store, t1.sync, storage);
    if (erased) await erased;
  };
  await t2.sync.pull();
  await erased;
  const fresh = await createStore(await openDb(dbName));
  assert.equal(fresh.state.accounts.length, 0, 'no record came back after the erase');
  assert.deepEqual(await fresh.outbox(), []);
  assert.ok(![...storage.m.keys()].some((k) => k.includes('cursor') || k === OWNER_KEY || k === SESSION_KEY), 'no sync key written after the erase');
});

test('erase and erase-first take the cross-tab lock and wait for an in-flight sync', async () => {
  const order = [];
  let queue = Promise.resolve();
  const locks = {
    request(name, fn) {
      const p = queue.then(() => fn());
      queue = p.catch(() => {});
      return p;
    },
  };
  const { storage, dbName, t1, backend } = await tabsAsA({ t1: { locks } });
  const t2 = await device(backend, { dbName, storage, signedIn: false, locks });
  await t2.sync.resume();
  let release;
  const gate = new Promise((r) => { release = r; });
  t2.client.hooks.before = async (kind) => { if (kind === 'select') { order.push('sync request'); await gate; } };
  const pulling = t2.sync.pull();
  await later(2);
  const realErase = t1.store.eraseAll;
  t1.store.eraseAll = async () => { order.push('eraseAll'); return realErase(); };
  const erasing = eraseThisDevice(t1.store, t1.sync, storage);
  await later(5);
  assert.deepEqual(order, ['sync request'], 'erase waits for the lock');
  release();
  await Promise.all([pulling, erasing]);
  assert.equal(order.at(-1), 'eraseAll');
});

// ---------------------------------------------------------------- 3: minor
test('push reconcile never adopts a far-future server copy; it is counted as ignored like on pull', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const a = await A.store.addAccount(acct({ name: 'v1' }));
  await A.sync.push();
  await A.store.updateAccount(a.id, { name: 'v2 local' });
  const realUpsert = A.client.upsert;
  A.client.upsert = async () => [];
  const realIds = A.client.selectIds;
  A.client.selectIds = async () => [{ id: a.id, data: { id: a.id, ...acct({ name: 'hand edited 2099' }) }, updated_at: '2099-01-01T00:00:00.000Z', deleted_at: null, synced_at: new Date().toISOString() }];
  await A.sync.push();
  assert.equal(A.store.state.accounts[0].name, 'v2 local', 'not adopted');
  assert.equal(A.sync.info().ignored, 1);
  assert.match(A.sync.info().lastError, /1 record from the cloud was ignored/);
  A.client.upsert = realUpsert;
  A.client.selectIds = realIds;
});

test('navigator.locks.request throwing or rejecting: friendly error status, no unhandled rejection', async () => {
  for (const locks of [
    { request() { throw new DOMException('denied', 'SecurityError'); } },
    { request: async () => { throw new DOMException('aborted', 'AbortError'); } },
  ]) {
    const backend = backendWithUser();
    const A = await device(backend, { signedIn: false, locks });
    await A.sync.signIn(EMAIL, PW);
    await A.sync.syncNow();
    assert.equal(A.sync.status(), 'error');
    assert.equal(A.sync.info().lastError, 'Sync didn’t finish. Cashflow will try again shortly.');
  }
});
