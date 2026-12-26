// Sync engine (js/sync.js) against a fake client over the in-memory backend (scripts/fake-backend.mjs).
// No network anywhere: the fake client calls the backend directly.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';
import { createSync, SYNC_TABLES, BATCH_SIZE, OVERLAP_MS, CURSOR_PREFIX, OWNER_KEY, cursorKey, importBlockedMessage, eraseThisDevice } from '../js/sync.js';
import { SyncError, SESSION_KEY } from '../js/supabase-lite.js';
import { createFakeBackend, FUTURE_CAP_MS } from '../scripts/fake-backend.mjs';

import { EMAIL, EMAIL_B, ORIGIN, PAGE, PW, acct, backendWithUser, device, fakeClient, fakeEnv, later, memStorage, newStore, settle, snapshot, spend } from './sync-helpers.js';

test('local newer than remote: local wins on pull and is pushed', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const a = await A.store.addAccount(acct({ name: 'Old' }));
  await A.sync.push();
  await later();
  await A.store.updateAccount(a.id, { name: 'Local newer' });
  // Server still has the older version: pulling must not overwrite the newer local edit.
  await A.sync.pull();
  assert.equal(A.store.state.accounts[0].name, 'Local newer');
  await A.sync.push();
  const B = await device(backend);
  assert.equal(B.store.state.accounts[0].name, 'Local newer');
});

test('remote newer than local: local is overwritten', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  const a = await A.store.addAccount(acct({ name: 'v1' }));
  await A.sync.push();
  await B.sync.pull();
  await later();
  await B.store.updateAccount(a.id, { name: 'from B' });
  await B.sync.push();
  await A.sync.pull();
  assert.equal(A.store.state.accounts[0].name, 'from B');
  assert.deepEqual(await A.store.outbox(), []);
});

test('a remote tombstone deletes locally; normal deletes sync', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  const a = await A.store.addAccount(acct());
  const e = await A.store.addEntry(spend(a.id));
  await A.sync.push();
  await B.sync.pull();
  assert.equal(B.store.state.entries.length, 1);
  await later();
  await A.store.deleteEntry(e.id);
  await A.sync.push();
  await B.sync.pull();
  assert.equal(B.store.state.entries.length, 0);
  assert.ok(B.store.getRecord('entries', e.id).deletedAt);
});

test('push failure leaves the outbox intact and status error; a later push succeeds and drains it', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  A.client.hooks.before = (kind) => { if (kind === 'upsert') throw new SyncError('server', 'The sync server had a problem (HTTP 503).', 503); };
  await A.sync.push();
  assert.equal(A.sync.status(), 'error');
  assert.match(A.sync.lastError(), /problem|retry/i);
  assert.equal((await A.store.outbox()).length, 1);
  A.client.hooks.before = null;
  await A.sync.push();
  assert.equal(A.sync.status(), 'synced');
  assert.equal(A.sync.lastError(), null);
  assert.deepEqual(await A.store.outbox(), []);
  assert.equal(backend.count(A.client.session().userId, 'accounts'), 1);
});

test('partial batch failure: accepted batches are acked, the rest stay queued and go on retry', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const a = await A.store.addAccount(acct());
  await A.sync.push();
  for (let i = 0; i < 450; i++) await A.store.addEntry(spend(a.id, { note: `e${i}` }));
  let upserts = 0;
  A.client.hooks.before = (kind) => { if (kind === 'upsert' && ++upserts === 2) throw new SyncError('network', 'Can’t reach the sync server.'); };
  await A.sync.push();
  assert.equal(A.sync.status(), 'error');
  assert.equal((await A.store.outbox()).length, 450 - BATCH_SIZE);
  assert.ok(A.client.reqs('upsert').every((r) => r.size <= BATCH_SIZE));
  A.client.hooks.before = null;
  await A.sync.push();
  assert.deepEqual(await A.store.outbox(), []);
  assert.equal(backend.count(A.client.session().userId, 'entries'), 450);
});

test('two devices editing offline converge to the same state through one backend', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  const cash = await A.store.addAccount(acct({ name: 'Cash', type: 'cash' }));
  const card = await A.store.addAccount(acct({ name: 'Card', type: 'credit_card' }));
  await A.store.addEntry(spend(cash.id, { note: 'lunch' }));
  await A.sync.push();
  await B.sync.pull();
  await later();
  // Both edit while "offline", including the same record.
  const e2 = await B.store.addEntry({ kind: 'transfer', date: '2027-01-06', accountId: cash.id, toAccountId: card.id, amount: 1000, currency: 'GBP' });
  await B.store.updateAccount(cash.id, { name: 'Cash (B)' });
  await later();
  await A.store.updateAccount(cash.id, { name: 'Cash (A, later)' });
  await A.store.saveGoal({ name: 'Trip', targetAmount: 50000, currency: 'GBP', accountIds: [cash.id] });
  await A.store.setSetting('theme', 'dark');
  await A.store.setSetting('rates', { GBP_INR: 1, asOf: '2027-01-01', source: 'manual' });
  await B.store.deleteEntry(e2.id);
  for (let i = 0; i < 2; i++) for (const d of [B, A]) { await d.sync.push(); await d.sync.pull(); }
  assert.equal(snapshot(A.store), snapshot(B.store));
  assert.equal(A.store.state.accounts.find((x) => x.id === cash.id).name, 'Cash (A, later)');
  assert.equal(B.store.state.settings.theme, 'dark');
  assert.notEqual(B.store.state.settings.rates.GBP_INR, 1, 'rates never sync');
  assert.equal([...backend.tables.settings.values()].some((r) => r.id === 'rates'), false);
});

test('server-side LWW: a stale push can not overwrite a newer row (offline device comes back)', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  const a = await A.store.addAccount(acct({ name: 'v1' }));
  await A.sync.push();
  await B.sync.pull();
  await A.store.updateAccount(a.id, { name: 'A offline edit (older)' });
  await later();
  await B.store.updateAccount(a.id, { name: 'B newer' });
  await B.sync.push();
  await A.sync.push(); // stale: server keeps B's
  await A.sync.pull();
  await B.sync.pull();
  assert.equal(A.store.state.accounts[0].name, 'B newer');
  assert.equal(B.store.state.accounts[0].name, 'B newer');
});

test('pull order: parents first (accounts, goals, rules, entries, settings, habits, habit_logs, to-dos); unresolved refs are kept', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  A.client.calls.length = 0;
  await A.sync.pull();
  assert.deepEqual(A.client.reqs('select').map((r) => r.table), SYNC_TABLES);
  assert.deepEqual(SYNC_TABLES, ['accounts', 'goals', 'rules', 'entries', 'settings', 'habits', 'habit_logs', 'spaces', 'boards', 'tasks']);
  // An entry whose account never arrives (e.g. deleted on the server by hand) is kept, not dropped.
  const uid = A.client.session().userId;
  backend.upsert(uid, 'entries', [{ id: 'orphan', data: { id: 'orphan', kind: 'spend', date: '2027-01-01', accountId: 'gone', amount: 1, currency: 'GBP' }, updated_at: new Date().toISOString(), deleted_at: null }]);
  await A.sync.pull();
  assert.equal(A.store.state.entries.find((e) => e.id === 'orphan').accountId, 'gone');
});

test('incremental pull: per-user cursor with overlap, stored outside the synced data', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  await A.sync.push();
  await A.sync.pull();
  const uid = A.client.session().userId;
  const cur = JSON.parse(A.client.storage.getItem(cursorKey(ORIGIN, uid)));
  assert.ok(cur.tables.accounts);
  A.client.calls.length = 0;
  await A.sync.pull();
  const since = A.client.reqs('select').find((r) => r.table === 'accounts').since;
  assert.equal(Date.parse(since), Date.parse(cur.tables.accounts) - OVERLAP_MS);
  assert.equal(A.store.state.settings[cursorKey(ORIGIN, uid)], undefined);
  assert.doesNotMatch(A.store.exportJson(), /cursor|access_token|refresh_token/);
});

test('no echo storm: records applied from a pull never re-enter the outbox; pull then push makes no upserts', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  const a = await A.store.addAccount(acct());
  for (let i = 0; i < 20; i++) await A.store.addEntry(spend(a.id));
  await A.sync.push();
  await A.sync.pull(); // own rows come back
  await B.sync.pull();
  assert.deepEqual(await A.store.outbox(), []);
  assert.deepEqual(await B.store.outbox(), []);
  A.client.calls.length = 0;
  B.client.calls.length = 0;
  await A.sync.push();
  await B.sync.push();
  assert.equal(A.client.reqs('upsert').length + B.client.reqs('upsert').length, 0);
  await B.sync.pull();
  assert.deepEqual(await B.store.outbox(), []);
});

test('clock skew: a row far ahead of this device is refused; the server caps fast clocks and devices adopt its value', async () => {
  let skew = 0;
  const backend = backendWithUser({ now: () => Date.now() + skew });
  const A = await device(backend);
  const uid = A.client.session().userId;
  // A row written straight into the table with a bogus 2099 timestamp (bypassing the server cap).
  backend.tables.accounts.set(`${uid}|bogus`, { user_id: uid, id: 'bogus', data: { id: 'bogus', ...acct({ name: 'Bogus' }) },
    updated_at: '2099-01-01T00:00:00.000Z', deleted_at: null, synced_at: new Date().toISOString() });
  await A.sync.pull();
  assert.equal(A.store.getRecord('accounts', 'bogus'), null, 'never applied');
  assert.equal(A.sync.info().ignored, 1);
  // A device whose clock is a year ahead: the server caps its write at server-now + 5 min...
  const B = await device(backend, { storeNow: () => new Date(Date.now() + 365 * 864e5).toISOString() });
  const b = await B.store.addAccount(acct({ name: 'from a fast clock' }));
  await B.sync.push();
  const stored = backend.tables.accounts.get(`${uid}|${b.id}`);
  assert.ok(Date.parse(stored.updated_at) <= Date.now() + FUTURE_CAP_MS + 1000, stored.updated_at);
  assert.equal(B.store.getRecord('accounts', b.id).updatedAt, stored.updated_at, 'B adopted the capped value');
  // ...so six minutes later an ordinary edit from a device with a correct clock wins everywhere.
  skew = FUTURE_CAP_MS + 60000;
  const C = await device(backend, { storeNow: () => new Date(Date.now() + skew).toISOString() });
  assert.equal(C.store.state.accounts.find((x) => x.id === b.id).name, 'from a fast clock');
  await C.store.updateAccount(b.id, { name: 'C real edit' });
  await C.sync.push();
  await A.sync.pull();
  await B.sync.pull();
  assert.equal(A.store.state.accounts.find((x) => x.id === b.id).name, 'C real edit');
  assert.equal(B.store.state.accounts.find((x) => x.id === b.id).name, 'C real edit');
});

test('session expiry mid-sync (refresh failed): stops after the accepted batch, signs out cleanly, friendly error', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const a = await A.store.addAccount(acct());
  await A.sync.push();
  for (let i = 0; i < 300; i++) await A.store.addEntry(spend(a.id));
  let ups = 0;
  A.client.hooks.before = (kind) => { if (kind === 'upsert' && ++ups === 2) throw new SyncError('session', `expired ${'secret-token'}`); };
  await A.sync.push();
  assert.equal(A.sync.signedIn(), false);
  assert.equal(A.sync.status(), 'offline');
  assert.match(A.sync.lastError(), /sign in again/i);
  assert.doesNotMatch(A.sync.lastError(), /secret-token/);
  assert.equal((await A.store.outbox()).length, 300 - BATCH_SIZE);
  assert.equal(A.env.timers.size, 0, 'no timers once signed out');
});

test('sign-out mid-sync stops cleanly: no further requests, no timers, status offline', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  A.sync.start();
  const a = await A.store.addAccount(acct());
  for (let i = 0; i < 450; i++) await A.store.addEntry(spend(a.id));
  let release;
  let reached;
  const gate = new Promise((r) => { release = r; });
  const atServer = new Promise((r) => { reached = r; });
  A.client.hooks.before = (kind) => { if (kind !== 'upsert') return null; reached(); return gate; };
  const p = A.sync.push();
  await atServer; // the first batch is in flight now
  await A.sync.signOut();
  release();
  await p;
  const after = A.client.calls.length;
  await later(5);
  assert.equal(A.client.calls.length, after);
  assert.equal(A.client.reqs('upsert').length, 1, 'only the in-flight request went out');
  assert.equal(A.sync.status(), 'offline');
  assert.equal(A.env.timers.size, 0);
  assert.equal(A.client.storage.getItem(cursorKey(ORIGIN, backend.authenticate(EMAIL, PW).id)), null);
});

test('large dataset: 5,000 entries push and pull in bounded requests', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const a = await A.store.addAccount(acct());
  await A.store.addEntry(spend(a.id));
  // Seed 5,000 entries in one transaction via a backup import (queued to the outbox like any write).
  const b = JSON.parse(A.store.exportJson());
  b.entries = Array.from({ length: 5000 }, (_, i) => ({ ...b.entries[0], id: `bulk-${i}`, note: `n${i}` }));
  await A.store.importJson(JSON.stringify(b));
  A.client.calls.length = 0;
  await A.sync.push();
  assert.equal(A.client.reqs('upsert').filter((r) => r.table === 'entries').length, Math.ceil(5000 / BATCH_SIZE));
  assert.ok(A.client.reqs('upsert').length <= Math.ceil(5000 / BATCH_SIZE) + 2);
  const B = await device(backend);
  assert.equal(B.store.state.entries.length, 5000);
  const selects = B.client.reqs('select');
  assert.ok(selects.length <= SYNC_TABLES.length + Math.ceil(5000 / PAGE), `selects: ${selects.length}`);
  assert.equal(snapshot(A.store), snapshot(B.store));
});

test('single-flight: overlapping push/pull calls never run requests concurrently', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const a = await A.store.addAccount(acct());
  for (let i = 0; i < 5; i++) await A.store.addEntry(spend(a.id));
  A.client.maxInflight = 0;
  await Promise.all([A.sync.push(), A.sync.pull(), A.sync.syncNow(), A.sync.push()]);
  assert.equal(A.client.maxInflight, 1);
  assert.deepEqual(await A.store.outbox(), []);
});

test('first sign-in with local data and a non-empty cloud asks to merge (counts); nothing syncs until confirmed', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  await A.sync.push();
  const B = await device(backend, { signedIn: false });
  await B.store.addAccount(acct({ name: 'Local only' }));
  await B.store.addAccount(acct({ name: 'Local two' }));
  const r = await B.sync.signIn(EMAIL, PW);
  assert.equal(r.needsConfirm, true);
  assert.deepEqual(r.local, { accounts: 2, entries: 0, rules: 0, goals: 0, habits: 0, spaces: 0, boards: 0, tasks: 0 });
  assert.deepEqual(r.remote, { accounts: 1, entries: 0, rules: 0, goals: 0, habits: 0, spaces: 0, boards: 0, tasks: 0 });
  assert.equal(B.client.reqs('select').length + B.client.reqs('upsert').length, 0);
  assert.equal(B.sync.status(), 'offline');
  await B.sync.confirmMerge();
  assert.equal(B.store.state.accounts.length, 3, 'merged, not replaced');
  await A.sync.pull();
  assert.equal(A.store.state.accounts.length, 3);
  // Cancel path signs out and leaves local data alone.
  const C = await device(backend, { signedIn: false });
  await C.store.addAccount(acct({ name: 'C' }));
  assert.equal((await C.sync.signIn(EMAIL, PW)).needsConfirm, true);
  await C.sync.cancelMerge();
  assert.equal(C.sync.signedIn(), false);
  assert.equal(C.store.state.accounts.length, 1);
});

test('no merge question when either side is empty; demo data does not count', async () => {
  const backend = backendWithUser();
  const A = await device(backend, { signedIn: false });
  await A.store.addAccount(acct());
  assert.equal((await A.sync.signIn(EMAIL, PW)).needsConfirm, false);
  const B = await device(backend, { signedIn: false });
  await B.store.loadDemo('2027-01-10');
  assert.equal((await B.sync.signIn(EMAIL, PW)).needsConfirm, false);
  assert.equal(B.store.state.accounts.filter((x) => !x.isDemo).length, 1);
  assert.equal([...backend.tables.accounts.values()].some((r) => r.data.isDemo), false, 'demo never pushed');
});

test('wrong password: friendly error, still signed out, no data requests', async () => {
  const backend = backendWithUser();
  const A = await device(backend, { signedIn: false });
  await assert.rejects(A.sync.signIn(EMAIL, 'nope'), (e) => e.code === 'auth');
  assert.equal(A.sync.signedIn(), false);
  assert.equal(A.client.reqs('select').length, 0);
});

test('triggers: debounced push after a local write, online event, visibility, 60s interval; none when signed out', async () => {
  const backend = backendWithUser();
  const env = fakeEnv();
  const A = await device(backend, { env });
  A.sync.start();
  const ms = [...env.timers.values()].map((t) => t.ms);
  assert.ok(ms.includes(60000), 'pull interval while visible');
  await A.store.addAccount(acct());
  assert.ok([...env.timers.values()].some((t) => t.ms === 1500 && !t.repeat), 'debounced push scheduled');
  A.client.calls.length = 0;
  env.fire(1500);
  await later(10);
  assert.equal(A.client.reqs('upsert').length, 1);
  A.client.calls.length = 0;
  env.win.dispatchEvent(new Event('online'));
  await later(10);
  assert.ok(A.client.reqs('select').length >= 1, 'online -> sync');
  env.doc.visibilityState = 'hidden';
  env.doc.dispatchEvent(new Event('visibilitychange'));
  assert.ok(![...env.timers.values()].some((t) => t.ms === 60000), 'no polling while hidden');
  A.client.calls.length = 0;
  env.doc.visibilityState = 'visible';
  env.doc.dispatchEvent(new Event('visibilitychange'));
  await later(10);
  assert.ok(A.client.reqs('select').length >= 1, 'visible -> pull');
  A.client.calls.length = 0;
  env.fire(60000);
  await later(10);
  assert.ok(A.client.reqs('select').length >= 1, 'interval -> pull');
  await A.sync.signOut();
  assert.equal(env.timers.size, 0);
  A.client.calls.length = 0;
  await A.store.addAccount(acct());
  env.win.dispatchEvent(new Event('online'));
  await later(10);
  assert.equal(env.timers.size, 0);
  assert.equal(A.client.calls.length, 0, 'signed out: no network');
});

test('offline: status offline and no requests; status values', async () => {
  const backend = backendWithUser();
  const env = fakeEnv();
  const A = await device(backend, { env });
  assert.equal(A.sync.status(), 'synced');
  env.online = false;
  A.client.calls.length = 0;
  await A.store.addAccount(acct());
  await A.sync.push();
  await A.sync.pull();
  assert.equal(A.client.calls.length, 0);
  assert.equal(A.sync.status(), 'offline');
  assert.equal(A.sync.info().signedIn, true);
  env.online = true;
  await A.sync.syncNow();
  assert.equal(A.sync.status(), 'synced');
  assert.ok(A.sync.lastSyncedAt());
  const seen = [];
  const off = A.sync.subscribe((i) => seen.push(i.status));
  await A.sync.syncNow();
  off();
  assert.deepEqual(seen.slice(0, 2), ['syncing', 'synced']);
});

test('resume at boot: needs a session AND a confirmed cursor; a half-finished first sign-in is undone', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  await A.sync.push();
  // Same storage + still-signed-in client = a reload.
  const env = fakeEnv();
  const sync2 = createSync(A.client, A.store, { storage: A.client.storage, isOnline: () => true, win: env.win, doc: env.doc,
    setTimeout: env.setTimeout, clearTimeout: env.clearTimeout, setInterval: env.setInterval, clearInterval: env.clearInterval });
  await sync2.resume();
  assert.equal(sync2.signedIn(), true);
  assert.ok(env.timers.size > 0);
  sync2.stop();
  assert.equal(env.timers.size, 0);
  // Signed in at the server but the merge was never confirmed (no cursor): treated as signed out.
  const B = await device(backend, { signedIn: false });
  await B.store.addAccount(acct());
  await B.sync.signIn(EMAIL, PW); // needsConfirm, then the page reloads
  const sync3 = createSync(B.client, B.store, { storage: B.client.storage, isOnline: () => true, win: env.win, doc: env.doc,
    setTimeout: env.setTimeout, clearTimeout: env.clearTimeout, setInterval: env.setInterval, clearInterval: env.clearInterval });
  await sync3.resume();
  assert.equal(sync3.signedIn(), false);
  assert.equal(B.client.session(), null);
});

test('errors are reported as friendly text only (no server text or secrets)', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  A.client.hooks.before = () => { throw new Error('raw failure with access_token=abc.def'); };
  await A.sync.push();
  assert.equal(A.sync.status(), 'error');
  assert.doesNotMatch(A.sync.lastError(), /access_token|abc\.def/);
  assert.doesNotMatch(JSON.stringify(A.sync.info()), /access_token|abc\.def/);
});

test('importing a backup is blocked while signed in to sync', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  assert.match(importBlockedMessage(A.sync), /Sign out .*first.*import.*sign in/i);
  await A.sync.signOut();
  assert.equal(importBlockedMessage(A.sync), null);
  assert.equal(importBlockedMessage(null), null);
});

test('erase this device: signs out first, clears session + cursors, wipes local data, leaves the cloud alone', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  await A.sync.push();
  const uid = A.client.session().userId;
  A.client.storage.setItem('cashflow.theme', 'dark'); // unrelated key survives this helper
  await eraseThisDevice(A.store, A.sync, A.client.storage);
  assert.equal(A.sync.signedIn(), false);
  assert.ok(A.client.reqs('signOut').length >= 1);
  assert.equal(A.client.storage.getItem(SESSION_KEY), null);
  assert.equal([...A.client.storage.m.keys()].some((k) => k.startsWith(CURSOR_PREFIX)), false);
  assert.equal(A.client.storage.getItem('cashflow.theme'), 'dark');
  assert.equal(A.store.state.accounts.length, 0);
  assert.equal(backend.count(uid, 'accounts'), 1, 'cloud copy stays');
  // Signing in again brings it back.
  const r = await A.sync.signIn(EMAIL, PW);
  assert.equal(r.needsConfirm, false);
  assert.equal(A.store.state.accounts.length, 1);
  // Without sync at all it still erases.
  const s2 = await newStore();
  await s2.addAccount(acct());
  await eraseThisDevice(s2, null, memStorage());
  assert.equal(s2.state.accounts.length, 0);
});

// ---------------------------------------------------------------- fix round 1 (security review)
test('cursor is scoped by backend origin + user id', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  await A.sync.push();
  await A.sync.pull();
  const uid = A.client.session().userId;
  assert.equal(cursorKey(ORIGIN, uid).startsWith(CURSOR_PREFIX), true);
  assert.notEqual(cursorKey(ORIGIN, uid), cursorKey('http://127.0.0.1:54321', uid));
  assert.ok(A.client.storage.getItem(cursorKey(ORIGIN, uid)));
  assert.equal([...A.client.storage.m.keys()].filter((k) => k.startsWith(CURSOR_PREFIX)).length, 1);
});

/** Device signed in as A with synced data, then signed out; backend also has user B with one account. */
async function deviceWithAData() {
  const backend = backendWithUser();
  const uidB = backend.addUser(EMAIL_B, PW);
  backend.upsert(uidB, 'accounts', [{ id: 'b-acc', data: { id: 'b-acc', ...acct({ name: 'B only' }) }, updated_at: new Date().toISOString(), deleted_at: null }]);
  const A = await device(backend);
  const a = await A.store.addAccount(acct({ name: 'A private' }));
  await A.store.addEntry(spend(a.id));
  await A.sync.push();
  const uidA = A.client.session().userId;
  await A.sync.signOut();
  await A.store.addEntry(spend(a.id, { note: 'made while signed out' })); // unsynced A change in the outbox
  return { backend, A, uidA, uidB };
}

test('owner of local data survives sign-out and session end; only erase clears it', async () => {
  const { A, uidA } = await deviceWithAData();
  assert.equal(JSON.parse(A.client.storage.getItem(OWNER_KEY)).userId, uidA);
  assert.equal(JSON.parse(A.client.storage.getItem(OWNER_KEY)).origin, ORIGIN);
  await eraseThisDevice(A.store, A.sync, A.client.storage);
  assert.equal(A.client.storage.getItem(OWNER_KEY), null);
});

test('signing in as another user on a device holding A\'s data always asks first; nothing of A is pushed or pulled', async () => {
  const { backend, A, uidA, uidB } = await deviceWithAData();
  A.client.calls.length = 0;
  const r = await A.sync.signIn(EMAIL_B, PW);
  assert.equal(r.needsConfirm, true);
  assert.equal(r.foreign, true);
  assert.equal(A.client.reqs('upsert').length + A.client.reqs('select').length, 0, 'no data request before the answer');
  assert.equal(backend.count(uidB, 'entries'), 0);
  assert.equal(A.sync.signedIn(), false);
  // Cancel: signed out, A's data untouched, owner still A.
  await A.sync.cancelMerge();
  assert.equal(A.store.state.entries.length, 2);
  assert.equal(JSON.parse(A.client.storage.getItem(OWNER_KEY)).userId, uidA);
  assert.equal(backend.count(uidB, 'entries'), 0);
});

test('foreign data asks even when the new user has a cursor here and an empty cloud', async () => {
  const backend = backendWithUser();
  const uidB = backend.addUser(EMAIL_B, PW);
  const A = await device(backend);
  await A.store.addAccount(acct({ name: 'A private' }));
  await A.sync.push();
  await A.sync.signOut();
  A.client.storage.setItem(cursorKey(ORIGIN, uidB), JSON.stringify({ tables: {} })); // B "was here" before
  const r = await A.sync.signIn(EMAIL_B, PW);
  assert.equal(r.needsConfirm, true);
  assert.equal(r.foreign, true);
  assert.equal(backend.count(uidB, 'accounts'), 0);
});

test('"Erase this device first" empties local data and pulls only the new user\'s records', async () => {
  const { backend, A, uidA, uidB } = await deviceWithAData();
  await A.sync.signIn(EMAIL_B, PW);
  await A.sync.confirmEraseFirst();
  assert.equal(A.sync.signedIn(), true);
  assert.deepEqual(A.store.state.accounts.map((x) => x.name), ['B only']);
  assert.equal(A.store.state.entries.length, 0);
  assert.equal(backend.count(uidB, 'accounts'), 1);
  assert.equal(backend.count(uidB, 'entries'), 0, 'none of A\'s records reached B');
  assert.equal(JSON.parse(A.client.storage.getItem(OWNER_KEY)).userId, uidB);
  assert.equal(backend.count(uidA, 'entries'), 1, 'A\'s cloud copy untouched');
});

test('explicit merge of foreign data copies all of it into the new account and transfers ownership', async () => {
  const { backend, A, uidB } = await deviceWithAData();
  await A.sync.signIn(EMAIL_B, PW);
  await A.sync.confirmMerge();
  assert.equal(backend.count(uidB, 'entries'), 2, 'already-synced and unsynced A entries both copied on explicit consent');
  assert.equal(backend.count(uidB, 'accounts'), 2);
  assert.equal(JSON.parse(A.client.storage.getItem(OWNER_KEY)).userId, uidB);
});

test('the same user signing back in is not treated as foreign', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  await A.sync.push();
  await A.sync.signOut();
  await A.store.addAccount(acct({ name: 'offline' }));
  const r = await A.sync.signIn(EMAIL, PW);
  assert.ok(!r.foreign);
});

test('a device whose data belongs to the same user id on another backend origin is treated as foreign', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  await A.sync.push();
  await A.sync.signOut();
  const uid = backend.authenticate(EMAIL, PW).id;
  A.client.storage.setItem(OWNER_KEY, JSON.stringify({ origin: 'http://127.0.0.1:54321', userId: uid }));
  const r = await A.sync.signIn(EMAIL, PW);
  assert.equal(r.foreign, true);
});

// ---------------------------------------------------------------- fix round 1b (resume, foreign detection)
async function aOwnedThenSignedOut(prepare) {
  const backend = backendWithUser();
  const uidB = backend.addUser(EMAIL_B, PW);
  const A = await device(backend);
  const uidA = A.client.session().userId;
  await prepare?.(A);
  await A.sync.push();
  await A.sync.signOut();
  return { backend, A, uidA, uidB };
}

test('owner mismatch with only tombstones left is still foreign', async () => {
  const { backend, A, uidB } = await aOwnedThenSignedOut(async (A) => {
    const a = await A.store.addAccount(acct());
    await A.store.deleteAccount(a.id);
  });
  assert.equal(A.store.state.accounts.length, 0);
  const r = await A.sync.signIn(EMAIL_B, PW);
  assert.equal(r.foreign, true);
  assert.equal(backend.count(uidB, 'accounts'), 0);
  assert.equal([...backend.tables.accounts.values()].filter((x) => x.user_id === uidB).length, 0, 'no tombstone pushed to B');
});

test('owner mismatch with only settings is foreign', async () => {
  const { A } = await aOwnedThenSignedOut(async (A) => { await A.store.setSetting('theme', 'dark'); });
  const r = await A.sync.signIn(EMAIL_B, PW);
  assert.equal(r.foreign, true);
});

test('owner mismatch with only queued outbox items is foreign', async () => {
  const { A } = await aOwnedThenSignedOut();
  // A store that reports no records but still has an item queued (defence in depth).
  const empty = { accounts: [], entries: [], rules: [], goals: [], settings: {} };
  const store = { ...A.store, state: empty, hasAnyRecords: async () => false, outbox: async () => [{ id: 'accounts:x', store: 'accounts', recordId: 'x', seq: 1, updatedAt: 'x' }] };
  const env = fakeEnv();
  const sync = createSync(A.client, store, { storage: A.client.storage, isOnline: () => true, win: env.win, doc: env.doc,
    setTimeout: env.setTimeout, clearTimeout: env.clearTimeout, setInterval: env.setInterval, clearInterval: env.clearInterval });
  const r = await sync.signIn(EMAIL_B, PW);
  assert.equal(r.foreign, true);
  assert.equal(A.client.reqs('upsert').length, 0, 'nothing pushed (A had nothing to push either)');
});

test('resume() as a different user than the data owner never syncs or pushes', async () => {
  const { A, uidB } = await aOwnedThenSignedOut(async (A) => { await A.store.addAccount(acct({ name: 'A private' })); });
  // B ended up signed in at the client level with a cursor on this device (e.g. an older version).
  await A.client.signIn(EMAIL_B, PW);
  A.client.storage.setItem(cursorKey(ORIGIN, uidB), JSON.stringify({ tables: {} }));
  A.client.calls.length = 0;
  const env = fakeEnv();
  const sync2 = createSync(A.client, A.store, { storage: A.client.storage, isOnline: () => true, win: env.win, doc: env.doc,
    setTimeout: env.setTimeout, clearTimeout: env.clearTimeout, setInterval: env.setInterval, clearInterval: env.clearInterval });
  await sync2.resume();
  assert.equal(sync2.signedIn(), false);
  assert.equal(A.client.session(), null, 'treated as an unanswered question: signed out');
  assert.equal(A.client.reqs('upsert').length + A.client.reqs('select').length, 0);
  assert.equal(env.timers.size, 0);
});

test('ownership change removes every other user/origin cursor', async () => {
  const { A, uidA, uidB } = await aOwnedThenSignedOut(async (A) => { await A.store.addAccount(acct()); await A.sync.push(); });
  A.client.storage.setItem(cursorKey(ORIGIN, uidA), JSON.stringify({ tables: {} }));
  A.client.storage.setItem(cursorKey('http://127.0.0.1:54321', uidB), JSON.stringify({ tables: {} }));
  await A.sync.signIn(EMAIL_B, PW);
  await A.sync.confirmMerge();
  const cursors = [...A.client.storage.m.keys()].filter((k) => k.startsWith(CURSOR_PREFIX));
  assert.deepEqual(cursors, [cursorKey(ORIGIN, uidB)]);
});

test('erase-first after an owner change leaves no tombstones, settings or outbox from the old owner', async () => {
  const { backend, A, uidB } = await aOwnedThenSignedOut(async (A) => {
    const a = await A.store.addAccount(acct());
    await A.store.deleteAccount(a.id);
    await A.store.setSetting('theme', 'dark');
  });
  await A.store.setSetting('displayCurrency', 'INR'); // queued while signed out
  await A.sync.signIn(EMAIL_B, PW);
  await A.sync.confirmEraseFirst();
  assert.equal(await A.store.hasAnyRecords(), false);
  assert.deepEqual(await A.store.outbox(), []);
  assert.equal(A.store.state.settings.theme, 'system');
  assert.equal([...backend.tables.settings.values()].filter((x) => x.user_id === uidB).length, 0);
});
