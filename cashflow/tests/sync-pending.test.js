// Fix round 4: a pending merge / erase-first question is pinned to the user it was asked for. If another
// tab changes the stored session meanwhile, answering it does nothing to the shared state.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_KEY } from '../js/sync.js';
import { SESSION_KEY } from '../js/supabase-lite.js';
import { EMAIL, EMAIL_B, PW, acct, backendWithUser, device, memStorage } from './sync-helpers.js';

const storageEvent = (key) => Object.assign(new Event('storage'), { key });
const cursorKeys = (storage, uid) => [...storage.m.keys()].filter((k) => k.startsWith('cashflow.sync.cursor.') && k.endsWith(`|${uid}`));

/** Tab 1 synced as A; tab 2 (same device) signs in as B and is asked about A's data. */
async function pendingAsB(opts = {}) {
  const backend = backendWithUser();
  const uidB = backend.addUser(EMAIL_B, PW);
  const dbName = `pend-${Math.random()}`;
  const storage = memStorage();
  const t1 = await device(backend, { dbName, storage });
  const uidA = t1.client.session().userId;
  await t1.store.addAccount(acct({ name: 'A data' }));
  await t1.sync.push();
  const t2 = await device(backend, { dbName, storage, signedIn: false, ...opts });
  const r = await t2.sync.signIn(EMAIL_B, PW);
  assert.equal(r.foreign, true);
  const ownerBefore = storage.getItem(OWNER_KEY);
  const asA = () => storage.setItem(SESSION_KEY, JSON.stringify({ id: uidA, email: EMAIL }));
  return { backend, storage, t1, t2, uidA, uidB, ownerBefore, asA };
}
const untouched = async (ctx) => {
  const { storage, t2, uidA, ownerBefore } = ctx;
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).id, uidA, 'A\'s session (other tab) kept');
  assert.equal(storage.getItem(OWNER_KEY), ownerBefore, 'owner marker unchanged');
  assert.equal(cursorKeys(storage, uidA).length, 1, 'A\'s cursor kept');
  assert.equal(await t2.store.hasAnyRecords(), true, 'device data kept');
  assert.equal(t2.sync.info().pendingMerge, false, 'this tab\'s question dropped');
  assert.equal(t2.sync.info().signedIn, false);
};

test('confirmMerge after another tab switched the session: nothing queued, nothing settled', async () => {
  const ctx = await pendingAsB();
  let queued = 0;
  const orig = ctx.t2.store.queueAll;
  ctx.t2.store.queueAll = async (...a) => { queued++; return orig(...a); };
  ctx.asA();
  await ctx.t2.sync.confirmMerge().catch(() => {});
  assert.equal(queued, 0);
  await untouched(ctx);
});

test('confirmMerge: session switched while queueAll runs -> aborts before settling', async () => {
  const ctx = await pendingAsB();
  const orig = ctx.t2.store.queueAll;
  ctx.t2.store.queueAll = async (...a) => { const r = await orig(...a); ctx.asA(); return r; };
  await ctx.t2.sync.confirmMerge().catch(() => {});
  assert.equal(cursorKeys(ctx.storage, ctx.uidB).length, 0, 'no cursor written for B');
  await untouched(ctx);
});

test('confirmEraseFirst: session switched before -> no erase, and the lock is not even waited for', async () => {
  let requested = 0;
  const ctx = await pendingAsB({ locks: { request: (name, fn) => { requested++; return fn(); } } });
  ctx.asA();
  requested = 0;
  await ctx.t2.sync.confirmEraseFirst().catch(() => {});
  assert.equal(requested, 0);
  await untouched(ctx);
});

test('confirmEraseFirst: session switched while waiting for the lock -> re-checked inside it, no erase', async () => {
  let ctx;
  const locks = { request: (name, fn) => { ctx.asA(); return fn(); } };
  ctx = await pendingAsB({ locks });
  await ctx.t2.sync.confirmEraseFirst().catch(() => {});
  await untouched(ctx);
});

test('confirmEraseFirst: owner marker changed while waiting for the lock -> no erase', async () => {
  let ctx;
  const locks = { request: (name, fn) => { ctx.storage.setItem(OWNER_KEY, JSON.stringify({ userId: 'someone-else', origin: 'x' })); return fn(); } };
  ctx = await pendingAsB({ locks });
  await ctx.t2.sync.confirmEraseFirst().catch(() => {});
  assert.equal(await ctx.t2.store.hasAnyRecords(), true, 'device data kept');
  assert.equal(JSON.parse(ctx.storage.getItem(OWNER_KEY)).userId, 'someone-else');
  assert.equal(ctx.t2.sync.info().pendingMerge, false);
});

test('cancelMerge / signOut after another tab switched the session leave that session and its cursor alone', async () => {
  for (const answer of ['cancelMerge', 'signOut']) {
    const ctx = await pendingAsB();
    ctx.asA();
    await ctx.t2.sync[answer]();
    await untouched(ctx);
  }
});

test('cancelMerge without interference still signs B out', async () => {
  const ctx = await pendingAsB();
  await ctx.t2.sync.cancelMerge();
  assert.equal(ctx.storage.getItem(SESSION_KEY), null);
});

test('a storage event for a new session user drops the pending question at once', async () => {
  const ctx = await pendingAsB();
  let notified = 0;
  ctx.t2.sync.subscribe(() => { notified++; });
  ctx.asA();
  ctx.t2.env.win.dispatchEvent(storageEvent(SESSION_KEY));
  assert.equal(ctx.t2.sync.info().pendingMerge, false);
  assert.ok(notified > 0);
});

test('settle uses the uid signIn returned: a session switched in between is refused as stale, never adopted', async () => {
  const backend = backendWithUser();
  const uidB = backend.addUser(EMAIL_B, PW);
  const storage = memStorage();
  const t = await device(backend, { storage, signedIn: false });
  const orig = t.client.signIn;
  t.client.signIn = async (...a) => { const s = await orig(...a); storage.setItem(SESSION_KEY, JSON.stringify({ id: uidB, email: EMAIL_B })); return s; };
  const e = await t.sync.signIn(EMAIL, PW).catch((x) => x);
  assert.equal(e?.code, 'stale');
  assert.equal(storage.getItem(OWNER_KEY), null, 'no owner written');
  assert.equal(t.sync.info().signedIn, false);
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).id, uidB, 'B\'s session untouched');
});

test('settle with the session gone in between: stale error, not a TypeError', async () => {
  const backend = backendWithUser();
  const storage = memStorage();
  const t = await device(backend, { storage, signedIn: false });
  const orig = t.client.signIn;
  t.client.signIn = async (...a) => { const s = await orig(...a); storage.removeItem(SESSION_KEY); return s; };
  const e = await t.sync.signIn(EMAIL, PW).catch((x) => x);
  assert.equal(e?.code, 'stale');
  assert.ok(!(e instanceof TypeError));
  assert.equal(storage.getItem(OWNER_KEY), null);
});

// ---------------------------------------------------------------- fix round 5
test('confirmMerge: owner marker changed by another tab -> stale, nothing queued or settled', async () => {
  const ctx = await pendingAsB();
  let queued = 0;
  const orig = ctx.t2.store.queueAll;
  ctx.t2.store.queueAll = async (...a) => { queued++; return orig(...a); };
  ctx.storage.setItem(OWNER_KEY, JSON.stringify({ userId: 'someone-else', origin: 'x' }));
  const e = await ctx.t2.sync.confirmMerge().catch((x) => x);
  assert.equal(e?.code, 'stale');
  assert.equal(queued, 0);
  assert.equal(JSON.parse(ctx.storage.getItem(OWNER_KEY)).userId, 'someone-else');
  assert.equal(ctx.t2.sync.info().pendingMerge, false);
  assert.equal(ctx.t2.sync.info().signedIn, false);
});

test('confirmMerge: owner marker changed while queueAll runs -> stale before settling', async () => {
  const ctx = await pendingAsB();
  const orig = ctx.t2.store.queueAll;
  ctx.t2.store.queueAll = async (...a) => { const r = await orig(...a); ctx.storage.setItem(OWNER_KEY, JSON.stringify({ userId: 'someone-else', origin: 'x' })); return r; };
  const e = await ctx.t2.sync.confirmMerge().catch((x) => x);
  assert.equal(e?.code, 'stale');
  assert.equal(JSON.parse(ctx.storage.getItem(OWNER_KEY)).userId, 'someone-else', 'owner not overwritten by B');
  assert.equal(cursorKeys(ctx.storage, ctx.uidB).length, 0);
});

test('signIn pins the owner marker it based the foreign decision on (read before any await)', async () => {
  const backend = backendWithUser();
  backend.addUser(EMAIL_B, PW);
  const dbName = `pend-${Math.random()}`;
  const storage = memStorage();
  const t1 = await device(backend, { dbName, storage });
  await t1.store.addAccount(acct({ name: 'A data' }));
  await t1.sync.push();
  const t2 = await device(backend, { dbName, storage, signedIn: false });
  const orig = t2.store.outbox;
  t2.store.outbox = async (...a) => { const r = await orig(...a); storage.setItem(OWNER_KEY, JSON.stringify({ userId: 'someone-else', origin: 'x' })); return r; };
  // The marker changed after the foreign decision was based on it: the question is refused right away
  // (and could not be answered later either).
  const e = await t2.sync.signIn(EMAIL_B, PW).catch((x) => x);
  assert.equal(e?.code, 'stale');
  assert.equal(t2.sync.info().pendingMerge, false);
  assert.equal((await t2.sync.confirmMerge().catch((x) => x))?.code, 'stale');
  assert.equal(JSON.parse(storage.getItem(OWNER_KEY)).userId, 'someone-else');
});

test('a storage event for a changed owner marker drops the pending question', async () => {
  const ctx = await pendingAsB();
  ctx.storage.setItem(OWNER_KEY, JSON.stringify({ userId: 'someone-else', origin: 'x' }));
  ctx.t2.env.win.dispatchEvent(storageEvent(OWNER_KEY));
  assert.equal(ctx.t2.sync.info().pendingMerge, false);
});

test('after the storage event dropped the question, cancelMerge and signOut never sign out the other tab\'s user', async () => {
  for (const answer of ['cancelMerge', 'signOut']) {
    const ctx = await pendingAsB();
    ctx.asA();
    ctx.t2.env.win.dispatchEvent(storageEvent(SESSION_KEY));
    assert.equal(ctx.t2.sync.info().pendingMerge, false);
    await ctx.t2.sync[answer]();
    await untouched(ctx);
  }
});

test('answering a question that was dropped throws stale (no silent success)', async () => {
  for (const answer of ['confirmMerge', 'confirmEraseFirst']) {
    const ctx = await pendingAsB();
    ctx.asA();
    ctx.t2.env.win.dispatchEvent(storageEvent(SESSION_KEY));
    const e = await ctx.t2.sync[answer]().catch((x) => x);
    assert.equal(e?.code, 'stale', answer);
    await untouched(ctx);
  }
});

test('cancelMerge with nothing pending does nothing (a confirmed tab stays signed in)', async () => {
  const backend = backendWithUser();
  const t = await device(backend);
  const before = t.client.calls.filter((c) => c.kind === 'signOut').length;
  await t.sync.cancelMerge();
  assert.equal(t.client.calls.filter((c) => c.kind === 'signOut').length, before);
  assert.equal(t.sync.info().signedIn, true);
});

test('cancelMerge after a silent switch (no storage event yet): no sign-out request is made at all', async () => {
  const ctx = await pendingAsB();
  ctx.asA();
  const before = ctx.t2.client.calls.filter((c) => c.kind === 'signOut').length;
  await ctx.t2.sync.cancelMerge();
  assert.equal(ctx.t2.client.calls.filter((c) => c.kind === 'signOut').length, before);
  await untouched(ctx);
});
