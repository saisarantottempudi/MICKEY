// Habits + habit ticks sync like every other record (tables habits / habit_logs), through the fake backend.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SYNC_TABLES, tableOf, storeOf } from '../js/sync.js';
import { TABLES } from '../js/supabase-lite.js';
import { FAKE_TABLES } from '../scripts/fake-backend.mjs';
import { backendWithUser, device, later } from './sync-helpers.js';

const T = new Date().toISOString().slice(0, 10);
const Y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const manual = (o = {}) => ({ name: 'Walk', icon: 'walk', kind: 'manual', startDate: '2026-01-01', schedule: { type: 'daily' }, ...o });

test('habit tables: in every table list, habits pulled and pushed before their ticks', () => {
  for (const list of [SYNC_TABLES, TABLES, FAKE_TABLES]) {
    assert.ok(list.includes('habits') && list.includes('habit_logs'), String(list));
  }
  assert.ok(SYNC_TABLES.indexOf('habits') < SYNC_TABLES.indexOf('habit_logs'));
  assert.equal(SYNC_TABLES.length, 10);
  assert.equal(tableOf('habitLogs'), 'habit_logs');
  assert.equal(storeOf('habit_logs'), 'habitLogs');
  assert.equal(tableOf('habits'), 'habits');
  assert.equal(storeOf('entries'), 'entries');
});

test('two devices converge on habits and ticks; unticks (tombstones) and deletes propagate', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  const h = await A.store.addHabit(manual());
  await A.store.setHabitDone(h.id, Y, true, T);
  await A.store.setHabitDone(h.id, T, true, T);
  await A.sync.push();
  assert.deepEqual(A.client.reqs('upsert').map((c) => c.table), ['habits', 'habit_logs']);
  assert.deepEqual(await A.store.outbox(), []);
  await B.sync.pull();
  const selects = B.client.reqs('select').map((c) => c.table);
  assert.ok(selects.indexOf('habits') < selects.indexOf('habit_logs'));
  assert.deepEqual(B.store.state.habits.map((x) => x.name), ['Walk']);
  assert.deepEqual(B.store.state.habitLogs.map((l) => l.date).sort(), [Y, T].sort());

  // B unticks today; A sees the tombstone.
  await later();
  await B.store.setHabitDone(h.id, T, false, T);
  await B.sync.push();
  await A.sync.pull();
  assert.deepEqual(A.store.state.habitLogs.map((l) => l.date), [Y]);
  assert.ok(A.store.getRecord('habitLogs', `${h.id}:${T}`).deletedAt);

  // A re-ticks it (same id, newer version) and archives the habit; B converges.
  await later();
  await A.store.setHabitDone(h.id, T, true, T);
  await A.store.updateHabit(h.id, { archived: true });
  await A.sync.push();
  await B.sync.pull();
  assert.equal(B.store.state.habitLogs.length, 2);
  assert.equal(B.store.state.habits[0].archived, true);

  // Delete on B propagates to A; Undo (restore) propagates back.
  await later();
  await B.store.deleteHabit(h.id);
  await B.sync.push();
  await A.sync.pull();
  assert.equal(A.store.state.habits.length, 0);
  await later();
  await A.store.restoreHabit(h.id);
  await A.sync.push();
  await B.sync.pull();
  assert.equal(B.store.state.habits.length, 1);
});

test('concurrent ticks of the same day on two devices end as one record on both', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  const h = await A.store.addHabit(manual());
  await A.sync.push();
  await B.sync.pull();
  await A.store.setHabitDone(h.id, T, true, T);
  await later();
  await B.store.setHabitDone(h.id, T, true, T);
  await A.sync.push();
  await B.sync.syncNow();
  await A.sync.pull();
  const a = A.store.getRecord('habitLogs', `${h.id}:${T}`);
  const b = B.store.getRecord('habitLogs', `${h.id}:${T}`);
  assert.deepEqual(a, b);
  assert.equal(a.deletedAt, undefined);
});

test('invalid remote habits and ticks are ignored and counted, valid ones applied', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const uid = A.client.session().userId;
  const now = new Date().toISOString();
  const put = (t, id, data) => backend.tables[t].set(`${uid}|${id}`, { user_id: uid, id, data: { id, ...data }, updated_at: now, deleted_at: null, synced_at: now });
  const good = { name: 'Read', icon: 'book', kind: 'manual', startDate: '2026-01-01', schedule: { type: 'daily' } };
  put('habits', 'ok', good);
  put('habits', 'icon', { ...good, icon: 'rocket' });
  put('habits', 'long', { ...good, name: 'x'.repeat(41) });
  put('habits', 'proto', JSON.parse('{"name":"P","icon":"book","kind":"manual","startDate":"2026-01-01","schedule":{"type":"daily"},"__proto__":{"polluted":true}}'));
  put('habit_logs', 'ok:2027-03-01', { habitId: 'ok', date: '2027-03-01' });
  put('habit_logs', 'ok:2027-02-30', { habitId: 'ok', date: '2027-02-30' });
  put('habit_logs', 'other:2027-03-01', { habitId: 'ok', date: '2027-03-01' });
  await A.sync.pull();
  assert.deepEqual(A.store.state.habits.map((x) => x.id), ['ok']);
  assert.deepEqual(A.store.state.habitLogs.map((x) => x.id), ['ok:2027-03-01']);
  assert.equal({}.polluted, undefined);
  assert.equal(A.sync.info().ignored, 5);
});

test('demo habits and their ticks never leave the device', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.loadDemo(T);
  const walk = A.store.state.habits.find((x) => x.schedule?.type === 'daily');
  await A.store.setHabitDone(walk.id, T, true, T);
  await A.sync.push();
  assert.equal(backend.tables.habits.size, 0);
  assert.equal(backend.tables.habit_logs.size, 0);
});

test('missing habit tables on the server: the status tells you to run supabase/schema.sql again', async () => {
  const { SyncError } = await import('../js/supabase-lite.js');
  const { friendlyError } = await import('../js/sync.js');
  assert.match(friendlyError({ code: 'schema' }), /Run supabase\/schema\.sql again \(new tables\)/);
  const backend = backendWithUser();
  const A = await device(backend);
  A.client.hooks.before = (kind, table) => {
    if (kind === 'select' && (table === 'habits' || table === 'habit_logs')) throw new SyncError('schema', 'missing table', 404);
  };
  await A.sync.syncNow();
  assert.equal(A.sync.status(), 'error');
  assert.match(A.sync.info().lastError, /Run supabase\/schema\.sql again \(new tables\)/);
});
