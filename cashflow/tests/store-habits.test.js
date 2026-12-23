// Store: habits + habit logs (tombstones, outbox, restore, batch ticks, export/import, erase, demo).
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, getAll } from '../js/db.js';
import { createStore } from '../js/store.js';

const T = '2027-03-10';
let n = 0;
const fresh = async () => {
  const db = await openDb(`sh-${++n}-${Math.random()}`);
  return { db, s: await createStore(db) };
};
const manual = (o = {}) => ({ name: 'Walk', icon: 'walk', kind: 'manual', startDate: '2027-03-01', schedule: { type: 'daily' }, ...o });
const auto = (o = {}) => ({ name: 'No spend', icon: 'coin', kind: 'auto', startDate: '2027-03-01', rule: { template: 'no_spend_day', params: {} }, ...o });
const err = (name) => (e) => e.message === name;

test('addHabit: validated, stamped (createdAt/updatedAt), queued for sync', async () => {
  const { s } = await fresh();
  const h = await s.addHabit(manual({ name: '  Walk  ' }));
  assert.equal(h.name, 'Walk', 'trimmed');
  assert.match(h.createdAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(h.createdAt, h.updatedAt);
  assert.equal(s.state.habits.length, 1);
  assert.deepEqual((await s.outbox()).map((o) => o.id), [`habits:${h.id}`]);
  await assert.rejects(s.addHabit(manual({ icon: 'rocket' })), err('InvalidHabit'));
  await assert.rejects(s.addHabit(manual({ name: 'x'.repeat(41) })), err('InvalidHabit'));
  await assert.rejects(s.addHabit(manual({ schedule: { type: 'perWeek', times: 9 } })), err('InvalidHabit'));
});

test('habit names are unique case-insensitively among live habits only', async () => {
  const { s } = await fresh();
  const a = await s.addHabit(manual({ name: 'Walk' }));
  await assert.rejects(s.addHabit(manual({ name: 'WALK ' })), err('DuplicateHabit'));
  const b = await s.addHabit(auto());
  await assert.rejects(s.updateHabit(b.id, { name: 'walk' }), err('DuplicateHabit'));
  await s.updateHabit(a.id, { name: 'Walk' }); // its own name is fine
  await s.deleteHabit(a.id);
  const c = await s.addHabit(manual({ name: 'walk' })); // the deleted one no longer counts
  await assert.rejects(s.restoreHabit(a.id), err('DuplicateHabit'));
  await s.deleteHabit(c.id);
  await s.restoreHabit(a.id);
  assert.deepEqual(s.state.habits.map((h) => h.name).sort(), ['No spend', 'Walk']);
});

test('updateHabit (incl. archive) and deleteHabit/restoreHabit round-trip; kind change keeps the shape valid', async () => {
  const { s, db } = await fresh();
  const h = await s.addHabit(manual());
  const archived = await s.updateHabit(h.id, { archived: true });
  assert.equal(archived.archived, true);
  assert.ok(archived.updatedAt > h.updatedAt);
  assert.equal(archived.createdAt, h.createdAt, 'createdAt never changes');
  await s.deleteHabit(h.id);
  assert.equal(s.state.habits.length, 0);
  const stored = (await getAll(db, 'habits'))[0];
  assert.ok(stored.deletedAt, 'tombstone kept for sync');
  const back = await s.restoreHabit(h.id);
  assert.equal(back.deletedAt, undefined);
  assert.equal(s.state.habits.length, 1);
  await assert.rejects(s.restoreHabit(h.id), err('NotFound'));
  await assert.rejects(s.updateHabit('nope', { name: 'x' }), err('NotFound'));
  // switching to auto must drop the schedule and bring a rule
  const swapped = await s.updateHabit(h.id, { kind: 'auto', schedule: undefined, rule: { template: 'log_daily', params: {} } });
  assert.equal(swapped.kind, 'auto');
});

test('setHabitDone: one log per habit per day; untick = tombstone; re-tick revives; restoreHabitLog undoes an untick', async () => {
  const { s, db } = await fresh();
  const h = await s.addHabit(manual());
  await s.setHabitDone(h.id, '2027-03-09', true, T);
  const id = `${h.id}:2027-03-09`;
  assert.deepEqual(s.state.habitLogs.map((l) => [l.id, l.habitId, l.date]), [[id, h.id, '2027-03-09']]);
  assert.ok((await s.outbox()).some((o) => o.id === `habitLogs:${id}`));
  const first = s.state.habitLogs[0];
  await s.setHabitDone(h.id, '2027-03-09', true, T); // no-op
  assert.equal(s.state.habitLogs[0].updatedAt, first.updatedAt);
  await s.setHabitDone(h.id, '2027-03-09', false, T);
  assert.equal(s.state.habitLogs.length, 0);
  assert.ok((await getAll(db, 'habitLogs'))[0].deletedAt);
  await s.restoreHabitLog(id);
  assert.equal(s.state.habitLogs.length, 1);
  await s.setHabitDone(h.id, '2027-03-09', false, T);
  await s.setHabitDone(h.id, '2027-03-09', true, T);
  const revived = s.state.habitLogs[0];
  assert.equal(revived.deletedAt, undefined);
  assert.ok(revived.updatedAt > first.updatedAt);
  assert.equal((await getAll(db, 'habitLogs')).length, 1, 'still one record per day');
});

test('setHabitDone refuses auto/unknown/archived habits, future and malformed dates', async () => {
  const { s } = await fresh();
  const a = await s.addHabit(auto());
  const m = await s.addHabit(manual());
  await assert.rejects(s.setHabitDone(a.id, T, true, T), err('NotManual'));
  await assert.rejects(s.setHabitDone('nope', T, true, T), err('NotFound'));
  await assert.rejects(s.setHabitDone(m.id, '2027-03-11', true, T), err('InvalidDate'));
  await assert.rejects(s.setHabitDone(m.id, '2027-02-30', true, T), err('InvalidDate'));
  await s.deleteHabit(m.id);
  await assert.rejects(s.setHabitDone(m.id, T, true, T), err('NotFound'));
  await assert.rejects(s.restoreHabitLog('nope:2027-03-01'), err('NotFound'));
});

test('setHabitTicks: several days in ONE transaction and one notification', async () => {
  const { s } = await fresh();
  const h = await s.addHabit(manual());
  let calls = 0;
  s.subscribe(() => calls++);
  await s.setHabitTicks([{ habitId: h.id, date: '2027-03-08', done: true }, { habitId: h.id, date: '2027-03-09', done: true }], T);
  assert.equal(calls, 1);
  assert.equal(s.state.habitLogs.length, 2);
  // all or nothing: one bad item leaves everything as it was
  await assert.rejects(s.setHabitTicks([{ habitId: h.id, date: '2027-03-07', done: true }, { habitId: h.id, date: 'bad', done: true }], T), err('InvalidDate'));
  assert.equal(s.state.habitLogs.length, 2);
});

test('restoreHabitLog refuses when its habit is gone', async () => {
  const { s } = await fresh();
  const h = await s.addHabit(manual());
  await s.setHabitDone(h.id, T, true, T);
  await s.setHabitDone(h.id, T, false, T);
  await s.deleteHabit(h.id);
  await assert.rejects(s.restoreHabitLog(`${h.id}:${T}`), err('NotFound'));
});

test('export/import carry habits and the live ticks of live habits; an old backup imports and clears them', async () => {
  const { s } = await fresh();
  const h = await s.addHabit(manual());
  const gone = await s.addHabit(manual({ name: 'Gone' }));
  await s.setHabitDone(h.id, '2027-03-08', true, T);
  await s.setHabitDone(h.id, '2027-03-09', true, T);
  await s.setHabitDone(h.id, '2027-03-09', false, T);
  await s.setHabitDone(gone.id, '2027-03-09', true, T);
  await s.deleteHabit(gone.id);
  const json = JSON.parse(s.exportJson());
  assert.deepEqual(json.habits.map((x) => x.name), ['Walk']);
  assert.deepEqual(json.habitLogs.map((l) => l.date), ['2027-03-08']);
  const other = (await fresh()).s;
  await other.importJson(JSON.stringify(json));
  assert.deepEqual(other.state.habits.map((x) => x.name), ['Walk']);
  assert.equal(other.state.habitLogs.length, 1);
  assert.ok((await other.outbox()).some((o) => o.store === 'habitLogs'), 'imported ticks sync');
  const old = { ...json };
  delete old.habits;
  delete old.habitLogs;
  await other.importJson(JSON.stringify(old));
  assert.equal(other.state.habits.length, 0);
  assert.equal(other.state.habitLogs.length, 0);
});

test('hasAnyRecords, queueAll and eraseAll cover habits and logs', async () => {
  const { s, db } = await fresh();
  assert.equal(await s.hasAnyRecords(), false);
  const h = await s.addHabit(manual());
  await s.setHabitDone(h.id, T, true, T);
  assert.equal(await s.hasAnyRecords(), true);
  await s.ackOutbox((await s.outbox()).map(({ id, seq }) => ({ id, seq })));
  assert.equal(await s.queueAll(), 2);
  assert.deepEqual((await s.outbox()).map((o) => o.store).sort(), ['habitLogs', 'habits']);
  await s.eraseAll();
  assert.equal(s.state.habits.length, 0);
  assert.deepEqual(await getAll(db, 'habits'), []);
  assert.deepEqual(await getAll(db, 'habitLogs'), []);
  assert.equal(await s.hasAnyRecords(), false);
});

test('demo: loadDemo adds generic demo habits with ticks (not queued); a tick on a demo habit is demo too; clearDemo removes all', async () => {
  const { s, db } = await fresh();
  await s.loadDemo(T);
  assert.ok(s.state.habits.length >= 3);
  assert.ok(s.state.habits.every((h) => h.isDemo && /^Demo /.test(h.name)));
  assert.ok(s.state.habitLogs.length > 10);
  assert.deepEqual(await s.outbox(), []);
  const walk = s.state.habits.find((h) => h.kind === 'manual' && h.schedule.type === 'daily');
  await s.setHabitDone(walk.id, T, false, T);
  await s.setHabitDone(walk.id, T, true, T);
  assert.equal(s.state.habitLogs.find((l) => l.date === T && l.habitId === walk.id).isDemo, true);
  assert.deepEqual(await s.outbox(), [], 'demo ticks never sync');
  const mine = await s.addHabit(manual({ name: 'Mine' }));
  await s.clearDemo();
  assert.deepEqual(s.state.habits.map((h) => h.id), [mine.id]);
  assert.equal((await getAll(db, 'habitLogs')).length, 0);
});

test('applyRemoteMany accepts habits and logs (last writer wins), never queued', async () => {
  const { s } = await fresh();
  const rec = { id: 'h9', name: 'Remote', icon: 'book', kind: 'manual', startDate: '2027-03-01', schedule: { type: 'daily' }, updatedAt: '2027-03-02T00:00:00.000Z' };
  assert.equal(await s.applyRemoteMany('habits', [rec]), 1);
  assert.equal(await s.applyRemoteMany('habitLogs', [{ id: 'h9:2027-03-02', habitId: 'h9', date: '2027-03-02', updatedAt: '2027-03-02T00:00:00.000Z' }]), 1);
  assert.equal(s.state.habits[0].name, 'Remote');
  assert.equal(s.state.habitLogs.length, 1);
  assert.deepEqual(await s.outbox(), []);
});

test('a name clash that arrived by sync does not block editing or archiving either habit; renaming INTO a clash still does', async () => {
  const { s } = await fresh();
  const mine = await s.addHabit(manual({ name: 'Walk' }));
  const remote = { id: 'hr', name: 'walk', icon: 'run', kind: 'manual', startDate: '2027-03-01', schedule: { type: 'daily' }, createdAt: '2027-03-02T00:00:00.000Z', updatedAt: '2027-03-02T00:00:00.000Z' };
  await s.applyRemoteMany('habits', [remote]);
  assert.equal(s.state.habits.length, 2);
  await s.updateHabit(mine.id, { icon: 'book' });
  await s.updateHabit('hr', { archived: true });
  await s.updateHabit('hr', { archived: false, name: 'WALK' }); // own name, other case: not a new clash
  assert.deepEqual(s.state.habits.map((h) => h.name).sort(), ['WALK', 'Walk']);
  const other = await s.addHabit(manual({ name: 'Read' }));
  await assert.rejects(s.updateHabit(other.id, { name: 'walk' }), err('DuplicateHabit'));
  await assert.rejects(s.updateHabit(mine.id, { name: 'Read' }), err('DuplicateHabit'));
});

test('loadDemo never creates a name clash with a live habit', async () => {
  const { s } = await fresh();
  await s.addHabit(manual({ name: 'Demo daily walk' }));
  await s.loadDemo(T);
  const names = s.state.habits.map((h) => h.name.toLowerCase());
  assert.equal(new Set(names).size, names.length);
  assert.ok(s.state.habits.filter((h) => h.isDemo).length >= 3);
  const demoIds = new Set(s.state.habits.filter((h) => h.isDemo).map((h) => h.id));
  assert.ok(s.state.habitLogs.every((l) => demoIds.has(l.habitId)), 'no ticks for a skipped demo habit');
});

test('setHabitDone refuses days before the habit start date', async () => {
  const { s } = await fresh();
  const h = await s.addHabit(manual({ startDate: '2027-03-05' }));
  await assert.rejects(s.setHabitDone(h.id, '2027-03-04', true, T), err('InvalidDate'));
  await assert.rejects(s.setHabitTicks([{ habitId: h.id, date: '2027-03-06', done: true }, { habitId: h.id, date: '2027-03-01', done: true }], T), err('InvalidDate'));
  assert.equal(s.state.habitLogs.length, 0);
  await s.setHabitDone(h.id, '2027-03-05', true, T);
  assert.equal(s.state.habitLogs.length, 1);
});

test('addAccount records createdOn, the local calendar day of creation', async () => {
  const { s } = await fresh();
  const { today } = await import('../js/format.js');
  const a = await s.addAccount({ name: 'Plan', type: 'pay_later', currency: 'GBP', openingBalance: 0 });
  assert.equal(a.createdOn, today());
  assert.match(a.createdAt, /^\d{4}-\d\d-\d\dT/);
});
