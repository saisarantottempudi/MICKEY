// Sync data-integrity cases from the second review: clock skew (C1), several tabs on one device (C2),
// invalid rows from the cloud (I3). Fake client over the in-memory backend only; no network.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';
import { createSync, cursorKey } from '../js/sync.js';
import { FUTURE_CAP_MS } from '../scripts/fake-backend.mjs';
import { ORIGIN, acct, backendWithUser, device, memStorage, spend } from './sync-helpers.js';

const T0 = Date.parse('2027-01-10T10:00:00.000Z');
const at = (ms) => () => new Date(ms()).toISOString();
const row = (uid, t, id, data, updatedAt, extra = {}) => ({ user_id: uid, id, data: { id, ...data }, updated_at: updatedAt, deleted_at: null, synced_at: new Date().toISOString(), ...extra });
const serverRow = (backend, uid, t, id) => backend.tables[t].get(`${uid}|${id}`);

// ---------------------------------------------------------------- C1: clock skew must never lose a newer edit
test('C1 repro: B renames a record it pulled from a 2-minute-fast device; the rename lands everywhere', async () => {
  let real = T0;
  const backend = backendWithUser({ now: () => real });
  const A = await device(backend, { storeNow: at(() => real + 120000), syncNow: () => real + 120000 });
  const B = await device(backend, { storeNow: at(() => real), syncNow: () => real });
  const uid = A.client.session().userId;
  const a = await A.store.addAccount(acct({ name: 'Bank' }));
  await A.sync.syncNow();
  real += 10000; await B.sync.syncNow();
  real += 10000; await A.store.addAccount(acct({ name: 'Other' })); await A.sync.syncNow(); await B.sync.syncNow();
  real += 10000; await B.store.updateAccount(a.id, { name: 'Renamed on B' });
  const mine = B.store.getRecord('accounts', a.id).updatedAt;
  assert.ok(mine > serverRow(backend, uid, 'accounts', a.id).updated_at, 'the edit is stamped after the version it edits');
  await B.sync.syncNow(); real += 10000; await B.sync.syncNow(); await A.sync.syncNow();
  assert.equal(serverRow(backend, uid, 'accounts', a.id).data.name, 'Renamed on B');
  assert.equal(A.store.state.accounts.find((x) => x.id === a.id).name, 'Renamed on B');
  assert.equal(B.store.state.accounts.find((x) => x.id === a.id).name, 'Renamed on B');
  assert.deepEqual(await B.store.outbox(), []);
});

test('C1: every stamping mutation is monotonic per record (ms ISO), whatever the device clock says', async () => {
  let clock = T0;
  const store = await createStore(await openDb(`mono-${Math.random()}`), { now: at(() => clock) });
  const a = await store.addAccount(acct());
  assert.equal(a.updatedAt, '2027-01-10T10:00:00.000Z');
  clock = T0 - 3600e3; // the clock jumps back an hour
  const u = await store.updateAccount(a.id, { name: 'x' });
  assert.equal(u.updatedAt, '2027-01-10T10:00:00.001Z');
  await store.deleteAccount(a.id);
  const t = store.getRecord('accounts', a.id);
  assert.equal(t.updatedAt, '2027-01-10T10:00:00.002Z');
  assert.equal(t.deletedAt, t.updatedAt);
  const r = await store.restoreAccount(a.id);
  assert.equal(r.updatedAt, '2027-01-10T10:00:00.003Z');
  clock = T0;
  await store.setSetting('theme', 'dark');
  clock = T0 - 1000;
  await store.setSetting('theme', 'light');
  assert.equal(store.getRecord('settings', 'theme').updatedAt, '2027-01-10T10:00:00.001Z');
  await store.setSettings({ theme: 'dark', buffer: 5 });
  assert.equal(store.getRecord('settings', 'theme').updatedAt, '2027-01-10T10:00:00.002Z');
  assert.equal(store.getRecord('settings', 'buffer').updatedAt, '2027-01-10T09:59:59.000Z', 'a new key uses the clock');
  clock = T0 + 5000;
  assert.equal((await store.updateAccount(a.id, { name: 'y' })).updatedAt, '2027-01-10T10:00:05.000Z', 'a later clock wins');
});

test('C1: a far-future (server-capped) row pulled by a slow-clock device can still be edited by it', async () => {
  let real = T0;
  const backend = backendWithUser({ now: () => real });
  const F = await device(backend, { storeNow: at(() => real + 365 * 864e5), syncNow: () => real + 365 * 864e5 });
  const S = await device(backend, { storeNow: at(() => real - 180000), syncNow: () => real - 180000 }); // 3 min slow
  const uid = F.client.session().userId;
  const f = await F.store.addAccount(acct({ name: 'from a year-fast clock' }));
  await F.sync.syncNow();
  assert.equal(serverRow(backend, uid, 'accounts', f.id).updated_at, new Date(real + FUTURE_CAP_MS).toISOString(), 'server capped it');
  assert.equal(F.store.getRecord('accounts', f.id).updatedAt, new Date(real + FUTURE_CAP_MS).toISOString(), 'F adopted the server stamp');
  real += 1000;
  await S.sync.syncNow();
  const pulled = S.store.getRecord('accounts', f.id);
  assert.ok(pulled.updatedAt >= serverRow(backend, uid, 'accounts', f.id).updated_at, 'the client view is never older than the server copy');
  await S.store.updateAccount(f.id, { name: 'S edit' });
  await S.sync.syncNow();
  assert.equal(serverRow(backend, uid, 'accounts', f.id).data.name, 'S edit');
  assert.deepEqual(await S.store.outbox(), []);
  real += 1000;
  await F.sync.syncNow();
  assert.equal(F.store.state.accounts.find((x) => x.id === f.id).name, 'S edit', 'the fast device takes the later edit');
});

test('C1: a write the server ignored (newer row there) is reconciled: server copy applied locally, outbox drained', async () => {
  let real = T0;
  const backend = backendWithUser({ now: () => real });
  const A = await device(backend, { storeNow: at(() => real), syncNow: () => real });
  const B = await device(backend, { storeNow: at(() => real - 30000), syncNow: () => real - 30000 }); // 30 s slow
  const uid = A.client.session().userId;
  const a = await A.store.addAccount(acct({ name: 'v1' }));
  await A.sync.syncNow(); await B.sync.syncNow();
  real += 10000;
  await A.store.updateAccount(a.id, { name: 'A newer' });
  await A.sync.push();
  real += 1000;
  await B.store.updateAccount(a.id, { name: 'B older clock' }); // stamped before A's edit
  await B.sync.push(); // the server drops it (older): B must not ack it as if it landed
  assert.equal(serverRow(backend, uid, 'accounts', a.id).data.name, 'A newer');
  assert.equal(B.store.state.accounts[0].name, 'A newer', 'B shows the version the server kept');
  assert.deepEqual(await B.store.outbox(), []);
  assert.ok(B.client.reqs('selectIds').length >= 1, 'B looked up the row the server kept');
  B.client.calls.length = 0;
  await B.sync.syncNow();
  assert.equal(B.client.reqs('upsert').length, 0, 'nothing left to push');
});

test('C1: a skipped write whose server copy is older (or missing) is never acked', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const a = await A.store.addAccount(acct({ name: 'v1' }));
  await A.sync.push();
  await A.store.updateAccount(a.id, { name: 'v2' });
  // A misbehaving server: accepts the request but writes nothing, and still has v1.
  const realUpsert = A.client.upsert;
  A.client.upsert = async () => [];
  await A.sync.push();
  assert.equal(A.sync.status(), 'error');
  assert.equal((await A.store.outbox()).length, 1, 'kept for retry');
  A.client.upsert = realUpsert;
  await A.sync.push();
  assert.deepEqual(await A.store.outbox(), []);
  assert.equal(serverRow(backend, A.client.session().userId, 'accounts', a.id).data.name, 'v2');
});

test('C1: a local edit made while a push is in flight survives the reconcile of the older version', async () => {
  let real = T0;
  const backend = backendWithUser({ now: () => real });
  const A = await device(backend, { storeNow: at(() => real + 365 * 864e5), syncNow: () => real });
  const a = await A.store.addAccount(acct({ name: 'v1' }));
  A.client.hooks.before = async (kind) => { if (kind === 'upsert') { A.client.hooks.before = null; await A.store.updateAccount(a.id, { name: 'edited during push' }); } };
  await A.sync.push(); // the server capped v1's stamp; adopting it must not overwrite the newer local edit
  assert.equal(A.store.state.accounts[0].name, 'edited during push');
  await A.sync.push();
  assert.equal(serverRow(backend, A.client.session().userId, 'accounts', a.id).data.name, 'edited during push');
  assert.deepEqual(await A.store.outbox(), []);
});

// ---------------------------------------------------------------- C2: several tabs share one IndexedDB
async function twoTabs(backend, opts = {}) {
  const dbName = `tabs-${Math.random()}`;
  const storage = memStorage();
  const t1 = await device(backend, { dbName, storage, ...opts.t1 });
  const t2 = await device(backend, { dbName, storage, ...opts.t2 });
  return { t1, t2, dbName };
}

test('C2 repro: a record written in tab 1 is pushed (not dropped) when tab 2 syncs first', async () => {
  const backend = backendWithUser();
  const { t1, t2 } = await twoTabs(backend);
  const uid = t1.client.session().userId;
  const a = await t1.store.addAccount(acct({ name: 'Made offline in tab 1' }));
  await t2.sync.syncNow(); // both tabs get 'online'; tab 2 runs first
  await t1.sync.syncNow();
  assert.equal(serverRow(backend, uid, 'accounts', a.id)?.data.name, 'Made offline in tab 1');
  assert.deepEqual(await t1.store.outbox(), []);
});

test('C2: a pull in a tab with stale memory never overwrites a newer record another tab wrote', async () => {
  let real = T0;
  const backend = backendWithUser({ now: () => real });
  const B = await device(backend, { storeNow: at(() => real), syncNow: () => real });
  const uid = B.client.session().userId;
  const r = await B.store.addAccount(acct({ name: 'v1', openingBalance: 1 }));
  await B.sync.push();
  const { t1, t2, dbName } = await twoTabs(backend, { t1: { storeNow: at(() => real), syncNow: () => real }, t2: { storeNow: at(() => real), syncNow: () => real } });
  await t1.sync.pull(); await t2.sync.pull();
  real += 1000; await B.store.updateAccount(r.id, { name: 'from B (older)' }); await B.sync.push();
  real += 1000; await t1.store.updateAccount(r.id, { name: 'tab 1 newest' });
  await t2.sync.pull(); // tab 2 still remembers v1; the DB has tab 1's newer edit
  const fresh = await createStore(await openDb(dbName));
  assert.equal(fresh.getRecord('accounts', r.id).name, 'tab 1 newest');
  await t2.sync.push();
  assert.equal(serverRow(backend, uid, 'accounts', r.id).data.name, 'tab 1 newest');
});

test('C2: a local edit on stale memory is retried on the stored record (no lost update, stamp after it)', async () => {
  const backend = backendWithUser();
  const { t1, t2, dbName } = await twoTabs(backend);
  const a = await t1.store.addAccount(acct({ name: 'v1', openingBalance: 1 }));
  await t2.store.reload();
  await t1.store.updateAccount(a.id, { openingBalance: 99 });
  const v2 = t1.store.getRecord('accounts', a.id);
  await t2.store.updateAccount(a.id, { name: 'renamed in tab 2' }); // tab 2's memory is behind
  const rec = (await createStore(await openDb(dbName))).getRecord('accounts', a.id);
  assert.equal(rec.name, 'renamed in tab 2');
  assert.equal(rec.openingBalance, 99, 'tab 1 edit kept');
  assert.ok(rec.updatedAt > v2.updatedAt);
});

test('C2: outbox sequence numbers never repeat across tabs, so a newer write is never acked away', async () => {
  const backend = backendWithUser();
  const { t1, t2 } = await twoTabs(backend);
  const uid = t1.client.session().userId;
  const a = await t1.store.addAccount(acct({ name: 'v1' }));
  t1.client.hooks.before = async (kind) => {
    if (kind !== 'upsert') return;
    t1.client.hooks.before = null;
    await t2.store.reload();
    await t2.store.updateAccount(a.id, { name: 'v2 from tab 2' }); // while tab 1 pushes v1
  };
  await t1.sync.push();
  assert.equal((await t1.store.outbox()).length, 1, 'tab 2 edit still queued');
  await t2.sync.push();
  assert.equal(serverRow(backend, uid, 'accounts', a.id).data.name, 'v2 from tab 2');
});

test('C2: sync runs single-flight across tabs through navigator.locks', async () => {
  const backend = backendWithUser();
  const held = [];
  let busy = false;
  let overlap = false;
  let queue = Promise.resolve();
  const locks = {
    request(name, fn) {
      held.push(name);
      const p = queue.then(async () => { busy = true; try { return await fn(); } finally { busy = false; } });
      queue = p.catch(() => {});
      return p;
    },
  };
  const { t1, t2 } = await twoTabs(backend, { t1: { locks }, t2: { locks } });
  const watch = async () => { if (!busy) overlap = true; };
  t1.client.hooks.before = watch;
  t2.client.hooks.before = watch;
  await t1.store.addAccount(acct());
  await Promise.all([t1.sync.syncNow(), t2.sync.syncNow(), t1.sync.syncNow()]);
  assert.ok(held.length >= 2);
  assert.ok(held.every((n) => n === 'cashflow-sync'));
  assert.equal(overlap, false, 'every request ran inside the cross-tab lock');
});

test('C2: other tabs refresh their memory when told the store changed (BroadcastChannel)', async () => {
  const listeners = new Set();
  const bus = () => {
    const ch = { onmessage: null, postMessage(m) { for (const o of listeners) if (o !== ch) o.onmessage?.({ data: m }); } };
    listeners.add(ch);
    return ch;
  };
  const dbName = `bc-${Math.random()}`;
  const s1 = await createStore(await openDb(dbName), { channel: bus() });
  const s2 = await createStore(await openDb(dbName), { channel: bus() });
  let notified = 0;
  s2.subscribe(() => notified++);
  await s1.addAccount(acct({ name: 'from tab 1' }));
  for (let i = 0; i < 20 && !s2.state.accounts.length; i++) await new Promise((r) => setTimeout(r, 1));
  assert.equal(s2.state.accounts[0]?.name, 'from tab 1');
  assert.ok(notified >= 1);
});

// ---------------------------------------------------------------- I3: invalid rows from the cloud
test('I3: invalid remote rows are skipped, counted and reported; valid ones apply; nothing crashes', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const uid = A.client.session().userId;
  const now = new Date().toISOString();
  const good = { name: 'Good', type: 'current', currency: 'GBP', openingBalance: 0 };
  const put = (t, r) => backend.tables[t].set(`${uid}|${r.id}`, r);
  put('accounts', row(uid, 'accounts', 'ok', good, now));
  put('accounts', row(uid, 'accounts', 'usd', { ...good, currency: 'USD' }, now));
  put('accounts', row(uid, 'accounts', 'demo', { ...good, isDemo: true }, now));
  put('accounts', row(uid, 'accounts', 'proto', JSON.parse('{"name":"P","type":"current","currency":"GBP","openingBalance":0,"__proto__":{"polluted":true}}'), now));
  put('accounts', row(uid, 'accounts', 'future', good, '2099-01-01T00:00:00.000Z'));
  put('entries', row(uid, 'entries', 'str', spend('ok', { amount: '500' }), now));
  put('entries', row(uid, 'entries', 'nan', spend('ok', { amount: NaN }), now));
  put('entries', row(uid, 'entries', 'date', spend('ok', { date: '2027-02-30' }), now));
  put('entries', row(uid, 'entries', 'fine', spend('ok'), now));
  put('settings', { user_id: uid, id: 'theme', data: { id: 'theme', value: 'neon' }, updated_at: now, deleted_at: null, synced_at: now });
  put('settings', { user_id: uid, id: 'evil', data: { id: 'evil', value: 1 }, updated_at: now, deleted_at: null, synced_at: now });
  put('settings', { user_id: uid, id: 'categories', data: { id: 'categories', value: { custom: 'nope' } }, updated_at: now, deleted_at: null, synced_at: now });
  put('settings', { user_id: uid, id: 'displayCurrency', data: { id: 'displayCurrency', value: 'INR' }, updated_at: now, deleted_at: null, synced_at: now });
  await A.sync.pull();
  assert.deepEqual(A.store.state.accounts.map((a) => a.id), ['ok']);
  assert.deepEqual(A.store.state.entries.map((e) => e.id), ['fine']);
  assert.equal(A.store.state.settings.displayCurrency, 'INR');
  assert.equal(A.store.state.settings.theme, 'system');
  assert.equal(A.store.getRecord('settings', 'evil'), null);
  assert.equal({}.polluted, undefined);
  const info = A.sync.info();
  assert.equal(info.status, 'synced');
  assert.equal(info.ignored, 10);
  assert.equal(info.lastError, '10 records from the cloud were ignored because they looked invalid.');
  // Seen again in the overlap window: still 10, not double counted.
  await A.sync.pull();
  assert.equal(A.sync.info().ignored, 10);
  // A valid later version of an ignored record applies and leaves the count.
  backend.upsert(uid, 'entries', [{ id: 'str', data: { id: 'str', ...spend('ok') }, updated_at: new Date(Date.now() + 1000).toISOString(), deleted_at: null }]);
  await A.sync.pull();
  assert.ok(A.store.state.entries.some((e) => e.id === 'str'));
  assert.equal(A.sync.info().ignored, 9);
  const cur = JSON.parse(A.client.storage.getItem(cursorKey(ORIGIN, uid)));
  assert.ok(cur.tables.entries, 'the cursor moved past invalid rows');
});

test('I3: one ignored record reads in the singular; the count survives a reload and clears on sign-out', async () => {
  const backend = backendWithUser();
  const storage = memStorage();
  const A = await device(backend, { storage });
  const uid = A.client.session().userId;
  const now = new Date().toISOString();
  backend.tables.goals.set(`${uid}|g`, row(uid, 'goals', 'g', { name: 'G', currency: 'GBP', targetAmount: -5, accountIds: [] }, now));
  await A.sync.pull();
  assert.equal(A.sync.info().lastError, '1 record from the cloud was ignored because it looked invalid.');
  const again = createSync(A.client, A.store, { storage, isOnline: () => true, win: null, doc: null, locks: null });
  await again.resume();
  assert.equal(again.info().ignored, 1);
  await again.signOut();
  assert.equal(again.info().lastError, null);
});

// ---------------------------------------------------------------- S6 / S7: erase order, merge sheet calls
import { OWNER_KEY, eraseThisDevice } from '../js/sync.js';
import { SESSION_KEY } from '../js/supabase-lite.js';
import { EMAIL_B, PW } from './sync-helpers.js';

async function foreignDevice() {
  const backend = backendWithUser();
  backend.addUser(EMAIL_B, PW);
  const A = await device(backend);
  await A.store.addAccount(acct({ name: 'A private' }));
  await A.sync.push();
  await A.sync.signOut();
  const owner = A.client.storage.getItem(OWNER_KEY);
  const r = await A.sync.signIn(EMAIL_B, PW);
  assert.equal(r.foreign, true);
  return { A, owner };
}

test('S6: "Erase this device first" keeps the owner marker if the erase fails', async () => {
  const { A, owner } = await foreignDevice();
  const real = A.store.eraseAll;
  A.store.eraseAll = async () => { throw new Error('QuotaExceeded'); };
  await assert.rejects(A.sync.confirmEraseFirst());
  assert.equal(A.client.storage.getItem(OWNER_KEY), owner, 'the data is still known to be the other account’s');
  assert.equal(A.store.state.accounts.length, 1);
  assert.equal(A.client.reqs('upsert').filter((x) => x.table === 'accounts').length, 1, 'nothing pushed after the failure');
  A.store.eraseAll = real;
  await A.sync.confirmEraseFirst();
  assert.equal(A.store.state.accounts.length, 0);
  assert.equal(JSON.parse(A.client.storage.getItem(OWNER_KEY)).userId, A.client.session().userId);
});

test('S6: eraseThisDevice clears session and cursors first but removes the owner marker only after a successful erase', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  await A.sync.push();
  const owner = A.client.storage.getItem(OWNER_KEY);
  const real = A.store.eraseAll;
  A.store.eraseAll = async () => { throw new Error('blocked'); };
  await assert.rejects(eraseThisDevice(A.store, A.sync, A.client.storage));
  assert.equal(A.client.storage.getItem(SESSION_KEY), null);
  assert.equal(A.client.storage.getItem(OWNER_KEY), owner);
  assert.ok(![...A.client.storage.m.keys()].some((k) => k.includes('cursor')));
  A.store.eraseAll = real;
  await eraseThisDevice(A.store, A.sync, A.client.storage);
  assert.equal(A.client.storage.getItem(OWNER_KEY), null);
});

test('S7: cancelMerge works detached from the sync object (no `this`)', async () => {
  const { A } = await foreignDevice();
  const { cancelMerge } = A.sync;
  await cancelMerge();
  assert.equal(A.client.session(), null);
  assert.equal(A.sync.info().pendingMerge, false);
});
