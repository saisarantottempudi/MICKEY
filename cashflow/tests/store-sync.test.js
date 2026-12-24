// Store hooks used by sync (Task 13): batch remote apply, tie rule, outbox pruning, raw record reads,
// serialised mutations, and the single device-local settings list.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';
import { DEVICE_LOCAL_SETTINGS } from '../js/models.js';
import { validateBackup } from '../js/backup-validate.js';
import { homeViewModel } from '../js/ui/home-vm.js';
import { transactionsViewModel } from '../js/ui/txn-vm.js';
import { accountsViewModel } from '../js/ui/accounts-vm.js';

let n = 0;
const fresh = async () => {
  const db = await openDb(`ss-${++n}-${Math.random()}`);
  return { db, s: await createStore(db) };
};
const T = (d) => `2027-01-0${d}T00:00:00.000Z`;
const acc = (id, o = {}) => ({ id, name: id, type: 'current', currency: 'GBP', openingBalance: 0, updatedAt: T(2), ...o });

test('DEVICE_LOCAL_SETTINGS is the one list: rates and the app PIN are device-local', () => {
  assert.deepEqual([...DEVICE_LOCAL_SETTINGS], ['rates', 'pin', 'pinAttempts', 'pinAutoLock']);
});

test('applyRemoteMany: one commit and one notification for many records; returns applied count', async () => {
  const { s } = await fresh();
  let calls = 0;
  s.subscribe(() => calls++);
  const recs = Array.from({ length: 50 }, (_, i) => acc(`a${i}`));
  assert.equal(await s.applyRemoteMany('accounts', recs), 50);
  assert.equal(calls, 1);
  assert.equal(s.state.accounts.length, 50);
  assert.deepEqual(await s.outbox(), []);
  assert.equal(await s.applyRemoteMany('accounts', recs), 0, 'identical records are not re-applied');
  assert.equal(calls, 1, 'nothing applied -> no notification');
});

test('applyRemoteMany: equal updatedAt with different content -> remote wins (deterministic tie rule)', async () => {
  const { s } = await fresh();
  await s.applyRemoteMany('accounts', [acc('x', { name: 'Mine' })]);
  assert.equal(await s.applyRemoteMany('accounts', [acc('x', { name: 'Theirs' })]), 1);
  assert.equal(s.state.accounts[0].name, 'Theirs');
  assert.equal(await s.applyRemoteMany('accounts', [acc('x', { name: 'Older', updatedAt: T(1) })]), 0);
  assert.equal(s.state.accounts[0].name, 'Theirs');
});

test('applyRemoteMany: a winning remote record drops the superseded outbox item; a newer local change stays queued', async () => {
  const { s } = await fresh();
  const a = await s.addAccount({ name: 'Local', type: 'current', currency: 'GBP', openingBalance: 0 });
  const b = await s.addAccount({ name: 'Local B', type: 'current', currency: 'GBP', openingBalance: 0 });
  assert.equal((await s.outbox()).length, 2);
  const future = new Date(Date.now() + 60000).toISOString();
  await s.applyRemoteMany('accounts', [
    { ...a, name: 'Remote newer', updatedAt: future },
    { ...b, name: 'Remote older', updatedAt: '2000-01-01T00:00:00.000Z' },
  ]);
  const ob = await s.outbox();
  assert.deepEqual(ob.map((o) => o.recordId), [b.id], 'only the still-newer local change remains to push');
  assert.equal(s.state.accounts.find((x) => x.id === a.id).name, 'Remote newer');
  assert.equal(s.state.accounts.find((x) => x.id === b.id).name, 'Local B');
});

test('applyRemoteMany: remote tombstones remove locally; entries with an unknown account are kept (not dropped)', async () => {
  const { s } = await fresh();
  await s.applyRemoteMany('accounts', [acc('a1')]);
  await s.applyRemoteMany('entries', [
    { id: 'e1', kind: 'spend', date: '2027-01-01', accountId: 'missing', amount: 100, currency: 'GBP', updatedAt: T(2) },
  ]);
  assert.equal(s.state.entries.length, 1, 'money record kept even though its account has not arrived');
  await s.applyRemoteMany('accounts', [acc('a1', { deletedAt: T(3), updatedAt: T(3) })]);
  assert.equal(s.state.accounts.length, 0);
  assert.equal(s.getRecord('accounts', 'a1').deletedAt, T(3));
});

test('applyRemoteMany: device-local settings and malformed records are ignored', async () => {
  const { s } = await fresh();
  const before = s.state.settings.rates;
  const applied = await s.applyRemoteMany('settings', [
    { id: 'rates', value: { GBP_INR: 1 }, updatedAt: T(9) },
    { id: 'theme', value: 'dark', updatedAt: T(2) },
    { value: 'no id', updatedAt: T(2) },
    { id: 'buffer', value: 5 }, // no updatedAt
  ]);
  assert.equal(applied, 1);
  assert.equal(s.state.settings.theme, 'dark');
  assert.deepEqual(s.state.settings.rates, before);
});

test('getRecord returns raw records including tombstones (copies), or null', async () => {
  const { s } = await fresh();
  const a = await s.addAccount({ name: 'A', type: 'current', currency: 'GBP', openingBalance: 0 });
  await s.deleteAccount(a.id);
  const r = s.getRecord('accounts', a.id);
  assert.ok(r.deletedAt);
  r.name = 'mutated';
  assert.equal(s.getRecord('accounts', a.id).name, 'A');
  assert.equal(s.getRecord('accounts', 'nope'), null);
  assert.equal(s.getRecord('bogus', 'x'), null);
});

test('mutations are serialised: a remote apply racing a local edit never loses the newer local write', async () => {
  const { s } = await fresh();
  const a = await s.addAccount({ name: 'v1', type: 'current', currency: 'GBP', openingBalance: 0 });
  const stale = { ...a, name: 'stale remote', updatedAt: new Date(Date.parse(a.updatedAt) + 1).toISOString() };
  // Start both without awaiting: the local edit gets a later timestamp than the stale remote.
  await new Promise((r) => setTimeout(r, 5));
  const p1 = s.updateAccount(a.id, { name: 'local v2' });
  const p2 = s.applyRemoteMany('accounts', [stale]);
  await Promise.all([p1, p2]);
  assert.equal(s.state.accounts[0].name, 'local v2');
});

test('backup validation drops every device-local setting', () => {
  const v = validateBackup(JSON.stringify({ version: 1, accounts: [], entries: [], rules: [], goals: [],
    settings: [{ id: 'rates', value: { GBP_INR: 100 }, updatedAt: T(1) }, { id: 'theme', value: 'dark', updatedAt: T(1) }] }));
  assert.ok(v.ok, v.errors?.join());
  assert.deepEqual(v.backup.settings.map((x) => x.id), ['theme']);
});

test('screens tolerate a synced entry whose account is not on this device (kept, not dropped)', async () => {
  const { s } = await fresh();
  await s.applyRemoteMany('accounts', [acc('a1')]);
  await s.applyRemoteMany('entries', [
    { id: 'e1', kind: 'spend', date: '2027-01-01', accountId: 'gone', amount: 100, currency: 'GBP', category: 'other', updatedAt: T(2) },
    { id: 'e2', kind: 'transfer', date: '2027-01-01', accountId: 'a1', toAccountId: 'gone', amount: 100, currency: 'GBP', updatedAt: T(2) },
  ]);
  assert.doesNotThrow(() => homeViewModel(s.state, '2027-01-10'));
  assert.doesNotThrow(() => accountsViewModel(s.state, '2027-01-10'));
  const t = transactionsViewModel(s.state, {}, '2027-01-10');
  assert.ok(JSON.stringify(t).includes('e1'), 'orphan entry still listed');
});

test('hasAnyRecords counts every record incl. tombstones and syncable settings, never device-local ones', async () => {
  const { s } = await fresh();
  assert.equal(await s.hasAnyRecords(), false);
  await s.setSetting('rates', { GBP_INR: 100, asOf: '2027-01-01', source: 'manual' });
  assert.equal(await s.hasAnyRecords(), false, 'rates is device-local');
  await s.setSetting('theme', 'dark');
  assert.equal(await s.hasAnyRecords(), true, 'a syncable setting counts');
  const { s: t } = await fresh();
  const a = await t.addAccount({ name: 'A', type: 'current', currency: 'GBP', openingBalance: 0 });
  await t.deleteAccount(a.id);
  assert.equal(t.state.accounts.length, 0);
  assert.equal(await t.hasAnyRecords(), true, 'a tombstone counts');
  await t.eraseAll();
  assert.equal(await t.hasAnyRecords(), false);
  assert.deepEqual(await t.outbox(), []);
});
