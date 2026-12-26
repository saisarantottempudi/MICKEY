import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, STORES, DB_VERSION } from '../js/db.js';

let n = 0;
const fresh = () => `db-test-${process.pid}-${++n}`;
const later = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/** What the v1 app created (and how its tabs behaved: no versionchange handler). */
function openV1(name, seed) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      for (const s of ['accounts', 'entries', 'rules', 'goals', 'settings', 'outbox']) req.result.createObjectStore(s, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      if (!seed) return resolve(db);
      const tx = db.transaction('accounts', 'readwrite');
      tx.objectStore('accounts').put(seed);
      tx.oncomplete = () => resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}
const all = (db, s) => new Promise((r) => { db.transaction(s).objectStore(s).getAll().onsuccess = (e) => r(e.target.result); });

test('v1 -> v2 upgrade keeps existing data and adds the meta store', async () => {
  const name = fresh();
  const v1 = await openV1(name, { id: 'a1', name: 'Kept' });
  v1.close();
  const db = await openDb(name);
  assert.equal(db.version, DB_VERSION);
  for (const s of STORES) assert.ok(db.objectStoreNames.contains(s), s);
  assert.ok(db.objectStoreNames.contains('meta'));
  assert.deepEqual((await all(db, 'accounts')).map((a) => a.name), ['Kept']);
  db.close();
});

test('an old-version tab blocking the upgrade: onBlocked fires, and the open finishes once it closes', async () => {
  const name = fresh();
  const v1 = await openV1(name, { id: 'a1', name: 'Kept' }); // old code: never closes on versionchange
  let blocked = 0;
  let done = false;
  const p = openDb(name, { onBlocked: () => { blocked++; } }).then((db) => { done = true; return db; });
  await later(30);
  assert.equal(blocked, 1);
  assert.equal(done, false, 'still waiting, not failed');
  v1.close();
  const db = await p;
  assert.equal(db.version, DB_VERSION);
  assert.deepEqual((await all(db, 'accounts')).map((a) => a.name), ['Kept']);
  db.close();
});

test('a newer version opening elsewhere: this connection closes (never blocks it) and onVersionChange is told', async () => {
  const name = fresh();
  let told = 0;
  const db = await openDb(name, { onVersionChange: () => { told++; } });
  const newer = await new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION + 1);
    req.onblocked = () => reject(new Error('blocked by the current-version tab'));
    req.onsuccess = () => resolve(req.result);
  });
  assert.equal(told, 1);
  assert.throws(() => db.transaction('accounts'), /closed|InvalidState/i);
  newer.close();
});

/** What the v2 app created: v1 stores + meta, with data in every store. */
function openV2(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 2);
    req.onupgradeneeded = () => {
      for (const s of ['accounts', 'entries', 'rules', 'goals', 'settings', 'outbox', 'meta']) req.result.createObjectStore(s, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['accounts', 'entries', 'outbox', 'meta', 'settings'], 'readwrite');
      tx.objectStore('accounts').put({ id: 'a1', name: 'Kept', updatedAt: '2027-01-01T00:00:00.000Z' });
      tx.objectStore('entries').put({ id: 'e1', accountId: 'a1', amount: 5, updatedAt: '2027-01-01T00:00:00.000Z' });
      tx.objectStore('outbox').put({ id: 'entries:e1', store: 'entries', recordId: 'e1', seq: 7 });
      tx.objectStore('meta').put({ id: 'eraseGen', value: 3 });
      tx.objectStore('settings').put({ id: 'theme', value: 'dark' });
      tx.oncomplete = () => resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

test('v2 upgrade is additive: every existing record is untouched, habits + habitLogs are added', async () => {
  const name = fresh();
  const v2 = await openV2(name);
  const before = {};
  for (const s of ['accounts', 'entries', 'outbox', 'meta', 'settings']) before[s] = await all(v2, s);
  v2.close();
  const db = await openDb(name);
  assert.equal(db.version, DB_VERSION);
  assert.ok(db.objectStoreNames.contains('habits'));
  assert.ok(db.objectStoreNames.contains('habitLogs'));
  for (const s of Object.keys(before)) assert.deepEqual(await all(db, s), before[s], s);
  assert.deepEqual(await all(db, 'habits'), []);
  db.close();
});

test('v3 -> v4 upgrade is additive: data in every v3 store is untouched, spaces + boards + tasks are added', async () => {
  const V3 = ['accounts', 'entries', 'rules', 'goals', 'settings', 'outbox', 'meta', 'habits', 'habitLogs'];
  const name = fresh();
  const v3 = await new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 3);
    req.onupgradeneeded = () => { for (const s of V3) req.result.createObjectStore(s, { keyPath: 'id' }); };
    req.onsuccess = () => {
      const tx = req.result.transaction(V3, 'readwrite');
      for (const s of V3) for (const i of [1, 2]) tx.objectStore(s).put({ id: `${s}-${i}`, value: i, updatedAt: '2027-01-01T00:00:00.000Z' });
      tx.oncomplete = () => resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  const before = {};
  for (const s of V3) before[s] = await all(v3, s);
  v3.close();
  const db = await openDb(name);
  assert.equal(db.version, 4);
  assert.equal(DB_VERSION, 4);
  for (const s of V3) { assert.equal(before[s].length, 2); assert.deepEqual(await all(db, s), before[s], s); }
  for (const s of ['spaces', 'boards', 'tasks']) assert.deepEqual(await all(db, s), [], s);
  db.close();
});
