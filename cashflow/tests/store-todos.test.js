// Store: spaces, boards, tasks (tombstones, outbox, cascades with exact-once restore, moves, columns,
// export/import, erase, demo).
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, getAll } from '../js/db.js';
import { createStore } from '../js/store.js';
import { effectiveDoneAt, groupByColumn, isDone, validateBoard, validateSpace, validateTask, isOverdue } from '../js/todos.js';

const T = '2027-03-10';
const FUTURE = '2090-01-01T00:00:00.000Z';
let n = 0;
const fresh = async () => {
  const db = await openDb(`st-${++n}-${Math.random()}`);
  return { db, s: await createStore(db) };
};
const err = (name) => (e) => e.message === name;
const setup = async (titles = []) => {
  const { db, s } = await fresh();
  const sp = await s.addSpace({ name: 'Garden' });
  const b = await s.addBoard({ spaceId: sp.id, name: 'Plan' });
  const t = {};
  for (const title of titles) t[title] = await s.addTask({ boardId: b.id, title });
  return { db, s, sp, b, t };
};
const titles = (s, boardId, columnId) => {
  const b = s.state.boards.find((x) => x.id === boardId);
  return groupByColumn(b, s.state.tasks).get(columnId).map((t) => t.title);
};
const counting = (s) => { const c = { n: 0 }; s.subscribe(() => { c.n++; }); return c; };
const clearOutbox = async (s) => s.ackOutbox((await s.outbox()).map(({ id, seq }) => ({ id, seq })));

test('add: defaults, trimmed, stamped, validated, queued', async () => {
  const { s } = await fresh();
  const sp = await s.addSpace({ name: '  My   garden ' });
  assert.equal(sp.name, 'My garden');
  assert.equal(sp.createdAt, sp.updatedAt);
  assert.deepEqual(validateSpace(sp), []);
  const b = await s.addBoard({ spaceId: sp.id, name: 'Plan' });
  assert.deepEqual(b.columns.map((c) => c.name), ['To do', 'Doing', 'Done']);
  assert.deepEqual(validateBoard(b), []);
  const t = await s.addTask({ boardId: b.id, title: ' Dig ', due: '', dueTime: '09:00', deletedAt: 'x', isDemo: true, doneAt: 'x', order: '!!' });
  assert.deepEqual([t.title, t.columnId, t.priority, t.notes, t.labelIds, t.checklist], ['Dig', b.columns[0].id, 'none', '', [], []]);
  for (const k of ['due', 'dueTime', 'deletedAt', 'isDemo', 'doneAt']) assert.equal(k in t, false, k);
  assert.deepEqual(validateTask(t, b), []);
  assert.deepEqual((await s.outbox()).map((o) => o.store).sort(), ['boards', 'spaces', 'tasks']);
  await assert.rejects(s.addSpace({ name: '' }), err('InvalidSpace'));
  await assert.rejects(s.addBoard({ spaceId: 'nope', name: 'X' }), err('NotFound'));
  await assert.rejects(s.addBoard({ spaceId: sp.id, name: 'x'.repeat(61) }), err('InvalidBoard'));
  await assert.rejects(s.addTask({ boardId: 'nope', title: 'X' }), err('NotFound'));
  await assert.rejects(s.addTask({ boardId: b.id, title: '' }), err('InvalidTask'));
  await assert.rejects(s.addTask({ boardId: b.id, title: 'X', columnId: 'nope' }), err('InvalidColumn'));
  await assert.rejects(s.addTask({ boardId: b.id, title: 'X', labelIds: ['nope'] }), err('InvalidTask'));
  await assert.rejects(s.addTask({ boardId: b.id, title: 'X', due: '2027-02-30' }), err('InvalidTask'));
});

test('columns, labels and checklist items added without an id get one', async () => {
  const { s, sp } = await setup();
  const b = await s.addBoard({ spaceId: sp.id, name: 'Two', columns: [{ name: 'A' }, { name: 'B', done: true }], labels: [{ name: 'L', color: 'green' }] });
  assert.deepEqual(validateBoard(b), []);
  const t = await s.addTask({ boardId: b.id, title: 'X', labelIds: [b.labels[0].id], checklist: [{ text: 'one' }] });
  assert.deepEqual(validateTask(t, b), []);
  assert.equal(t.checklist[0].done, false);
});

test('space names: unique among live, checked only when the name changes', async () => {
  const { s } = await fresh();
  const a = await s.addSpace({ name: 'Garden' });
  await assert.rejects(s.addSpace({ name: ' GARDEN ' }), err('DuplicateSpace'));
  // The same name arrives from another device.
  await s.applyRemoteMany('spaces', [{ ...a, id: 'remote', updatedAt: '2027-03-02T00:00:00.000Z' }]);
  await s.updateSpace(a.id, { color: 'red' });
  await s.updateSpace('remote', { archived: true });
  await s.updateSpace('remote', { archived: false, name: 'GARDEN' });
  const c = await s.addSpace({ name: 'Kitchen' });
  await assert.rejects(s.updateSpace(c.id, { name: 'garden' }), err('DuplicateSpace'));
  await assert.rejects(s.updateSpace(a.id, { name: 'Kitchen' }), err('DuplicateSpace'));
  await s.deleteSpace(c.id);
  await s.updateSpace(a.id, { name: 'Kitchen' });
  await assert.rejects(s.restoreSpace(c.id), err('DuplicateSpace'));
  await s.updateSpace(a.id, { name: 'Shed' });
  await s.restoreSpace(c.id);
});

test('update: only editable fields change; clearing the date clears the time', async () => {
  const { s, b, t } = await setup(['A']);
  const u = await s.updateTask(t.A.id, { due: '2027-03-12', dueTime: '09:30', priority: 'high', createdAt: 'x', isDemo: true, id: 'zz' });
  assert.deepEqual([u.id, u.createdAt, u.isDemo, u.due, u.dueTime], [t.A.id, t.A.createdAt, undefined, '2027-03-12', '09:30']);
  assert.ok(u.updatedAt > t.A.updatedAt);
  const v = await s.updateTask(t.A.id, { due: null });
  assert.equal('due' in v || 'dueTime' in v, false);
  await assert.rejects(s.updateTask(t.A.id, { priority: 'urgent' }), err('InvalidTask'));
  await assert.rejects(s.updateTask(t.A.id, { boardId: 'other' }), err('InvalidTask'));
  await assert.rejects(s.updateTask('nope', { title: 'x' }), err('NotFound'));
  await assert.rejects(s.updateBoard('nope', { name: 'x' }), err('NotFound'));
  await assert.rejects(s.updateSpace('nope', { name: 'x' }), err('NotFound'));
  await s.updateBoard(b.id, { name: 'New name', archived: true });
  assert.equal(s.state.boards[0].name, 'New name');
});

test('list*: live only, in order; nothing under a deleted parent', async () => {
  const { s, sp, b, t } = await setup(['A', 'B', 'C']);
  const sp2 = await s.addSpace({ name: 'Second' });
  assert.deepEqual(s.listSpaces().map((x) => x.name), ['Garden', 'Second']);
  await s.updateSpace(sp2.id, { order: '1' });
  assert.deepEqual(s.listSpaces().map((x) => x.name), ['Second', 'Garden']);
  assert.deepEqual(s.listBoards(sp.id).map((x) => x.id), [b.id]);
  await s.deleteTask(t.B.id);
  assert.deepEqual(s.listTasks(b.id).map((x) => x.title), ['A', 'C']);
  await s.restoreTask(t.B.id);
  assert.deepEqual(s.listTasks(b.id).map((x) => x.title), ['A', 'B', 'C']);
  await assert.rejects(s.restoreTask(t.B.id), err('NotFound'));
  await s.deleteBoard(b.id);
  await s.applyRemoteMany('tasks', [{ ...t.A, updatedAt: FUTURE }]);
  assert.deepEqual(s.listTasks(b.id), []);
  assert.deepEqual(s.listBoards(sp.id), []);
  await assert.rejects(s.restoreTask(t.B.id), err('NotFound'));
});

test('moveTask: a drop at the top stays at the top when the task below it has gone', async () => {
  const { s, b, t } = await setup(['A', 'B', 'C']);
  const order = () => titles(s, b.id, 'todo').join('');
  await s.moveTask(t.C.id, { columnId: 'todo', beforeId: null, afterId: 'gone' });
  assert.equal(order(), 'CAB');
  await s.moveTask(t.C.id, { columnId: 'todo', beforeId: 'gone', afterId: 'gone too' });
  assert.equal(order(), 'ABC', 'not a top drop: the end');
  await s.moveTask(t.A.id, { columnId: 'todo', beforeId: null, afterId: null });
  assert.equal(order(), 'BCA');
});

test('moveTask: beforeId is the task above, afterId the task below; one write, one notification', async () => {
  const { s, b, t } = await setup(['A', 'B', 'C']);
  await clearOutbox(s);
  const c = counting(s);
  await s.moveTask(t.C.id, { beforeId: t.A.id, afterId: t.B.id });
  assert.deepEqual(titles(s, b.id, 'todo'), ['A', 'C', 'B']);
  assert.equal(c.n, 1);
  assert.deepEqual((await s.outbox()).map((o) => o.recordId), [t.C.id]);
  await s.moveTask(t.B.id, { afterId: t.A.id });
  assert.deepEqual(titles(s, b.id, 'todo'), ['B', 'A', 'C']);
  await s.moveTask(t.B.id, {});
  assert.deepEqual(titles(s, b.id, 'todo'), ['A', 'C', 'B']);
  const before = s.state.tasks.find((x) => x.id === t.C.id);
  await s.moveTask(t.C.id, { beforeId: t.A.id });
  assert.equal(s.state.tasks.find((x) => x.id === t.C.id).updatedAt, before.updatedAt, 'already there: nothing written');
  await s.moveTask(t.A.id, { columnId: 'doing', beforeId: 'gone', afterId: t.C.id });
  assert.deepEqual(titles(s, b.id, 'doing'), ['A'], 'neighbours that left the column are ignored');
  await assert.rejects(s.moveTask(t.A.id, { columnId: 'nope' }), err('InvalidColumn'));
  await assert.rejects(s.moveTask('nope', {}), err('NotFound'));
});

test('moveTask: doneAt is set on entering a done column and cleared on leaving; updateTask({columnId}) does the same', async () => {
  const { s, b, t } = await setup(['A', 'B']);
  const d = await s.moveTask(t.A.id, { columnId: 'done' });
  assert.equal(d.doneAt, d.updatedAt);
  assert.equal(isOverdue({ ...d, due: '2000-01-01' }, T), false);
  assert.equal((await s.updateTask(t.A.id, { title: 'A2' })).doneAt, d.doneAt, 'kept');
  assert.equal('doneAt' in await s.moveTask(t.A.id, { columnId: 'todo' }), false);
  assert.deepEqual(titles(s, b.id, 'todo'), ['B', 'A2']);
  assert.ok((await s.updateTask(t.B.id, { columnId: 'done' })).doneAt);
  assert.ok((await s.addTask({ boardId: b.id, title: 'C', columnId: 'done' })).doneAt);
  assert.deepEqual(titles(s, b.id, 'done'), ['B', 'C']);
});

test('moveTask between equal orders (two devices) or into a worn-out gap renumbers the column in the same write', async () => {
  const { s, b, t } = await setup(['A', 'B', 'C']);
  const tie = (x, order) => ({ ...x, order, updatedAt: FUTURE });
  await s.applyRemoteMany('tasks', [tie(t.A, 'V'), tie(t.B, 'V')]);
  const [first, second] = s.listTasks(b.id).filter((x) => x.title !== 'C').map((x) => x.title);
  await s.moveTask(t.C.id, { beforeId: t[first].id, afterId: t[second].id });
  assert.deepEqual(titles(s, b.id, 'todo'), [first, 'C', second]);
  assert.equal(new Set(s.state.tasks.map((x) => x.order)).size, 3);
  const cur = s.listTasks(b.id);
  await s.applyRemoteMany('tasks', [{ ...cur[0], order: 'V', updatedAt: '2091-01-01T00:00:00.000Z' }, { ...cur[1], order: `V${'0'.repeat(150)}1`, updatedAt: '2091-01-01T00:00:00.000Z' }]);
  await s.moveTask(cur[2].id, { beforeId: cur[0].id });
  assert.deepEqual(titles(s, b.id, 'todo'), [first, second, 'C']);
  assert.ok(s.state.tasks.every((x) => x.order.length < 10));
});

test('deleteColumn moves its tasks to the end of the first column; restoreColumn puts back only those still there', async () => {
  const { s, b, t } = await setup(['A', 'B', 'C', 'D']);
  for (const k of ['B', 'C', 'D']) await s.moveTask(t[k].id, { columnId: 'done' });
  const doneAt = s.state.tasks.find((x) => x.id === t.B.id).doneAt;
  const c = counting(s);
  const undo = await s.deleteColumn(b.id, 'done');
  assert.equal(c.n, 1);
  assert.deepEqual(titles(s, b.id, 'todo'), ['A', 'B', 'C', 'D']);
  assert.ok(s.state.tasks.every((x) => x.columnId === 'todo' && !x.doneAt));
  await s.moveTask(t.C.id, { columnId: 'doing' });
  await s.updateTask(t.D.id, { title: 'D2' });
  await s.restoreColumn(undo);
  assert.deepEqual(s.state.boards[0].columns.map((x) => x.id), ['todo', 'doing', 'done']);
  assert.deepEqual([titles(s, b.id, 'todo'), titles(s, b.id, 'doing'), titles(s, b.id, 'done')], [['A'], ['C'], ['B', 'D2']]);
  assert.equal(s.state.tasks.find((x) => x.id === t.B.id).doneAt, doneAt);
  await assert.rejects(s.restoreColumn(undo), err('NotFound'));
  // the first column itself can go; the next one takes its tasks
  await s.deleteColumn(b.id, 'todo');
  assert.deepEqual(titles(s, b.id, 'doing'), ['C', 'A']);
  await assert.rejects(s.deleteColumn(b.id, 'done'), err('InvalidBoard'), 'at least 2 columns');
  await assert.rejects(s.deleteColumn(b.id, 'nope'), err('NotFound'));
  await assert.rejects(s.deleteColumn('nope', 'todo'), err('NotFound'));
});

test('updateBoard: dropping a column re-homes its tasks; changing the done flag updates doneAt; a removed label never blocks an edit', async () => {
  const { s, b, t } = await setup(['A', 'B']);
  await s.updateBoard(b.id, { labels: [{ id: 'l1', name: 'Soon', color: 'red' }] });
  await s.updateTask(t.A.id, { labelIds: ['l1'] });
  await s.updateBoard(b.id, { labels: [] });
  assert.deepEqual((await s.updateTask(t.A.id, { title: 'A2' })).labelIds, []);
  await s.moveTask(t.A.id, { columnId: 'doing' });
  await s.updateBoard(b.id, { columns: b.columns.map((x) => ({ ...x, done: x.id !== 'todo' })) });
  assert.ok(s.state.tasks.find((x) => x.id === t.A.id).doneAt);
  await s.updateBoard(b.id, { columns: b.columns.filter((x) => x.id !== 'doing') });
  const a = s.state.tasks.find((x) => x.id === t.A.id);
  assert.deepEqual([a.columnId, 'doneAt' in a], ['todo', false]);
});

test('deleteBoard / restoreBoard: children in one transaction, exactly those, exactly once', async () => {
  const { db, s, b, t } = await setup(['A', 'B', 'C']);
  await s.deleteTask(t.A.id); // deleted on its own earlier: must stay deleted
  await clearOutbox(s);
  const c = counting(s);
  await s.deleteBoard(b.id);
  assert.equal(c.n, 1);
  assert.equal(s.state.tasks.length + s.state.boards.length, 0);
  assert.equal((await s.outbox()).length, 3);
  assert.ok((await getAll(db, 'tasks')).every((x) => x.deletedAt));
  await s.restoreBoard(b.id);
  assert.equal(c.n, 2);
  assert.deepEqual(titles(s, b.id, 'todo'), ['B', 'C']);
  assert.ok([...s.state.tasks, ...s.state.boards].every((x) => !('deletedAt' in x) && !('deletedWith' in x)));
  await assert.rejects(s.restoreBoard(b.id), err('NotFound'));
  await s.restoreTask(t.A.id);
  assert.equal(s.state.tasks.length, 3);
});

test('deleteSpace / restoreSpace: a board deleted earlier stays deleted and can still be restored on its own', async () => {
  const { s, sp, b, t } = await setup(['A']);
  const b2 = await s.addBoard({ spaceId: sp.id, name: 'Second' });
  const x = await s.addTask({ boardId: b2.id, title: 'X' });
  await s.deleteBoard(b2.id);
  await s.deleteSpace(sp.id);
  assert.equal(s.state.spaces.length + s.state.boards.length + s.state.tasks.length, 0);
  await assert.rejects(s.restoreBoard(b.id), err('NotFound'), 'its space is gone');
  await assert.rejects(s.restoreBoard(b2.id), err('NotFound'));
  await s.restoreSpace(sp.id);
  assert.deepEqual([s.state.boards.map((r) => r.id), s.state.tasks.map((r) => r.id)], [[b.id], [t.A.id]]);
  await assert.rejects(s.restoreSpace(sp.id), err('NotFound'));
  await s.restoreBoard(b2.id);
  assert.deepEqual(s.listTasks(b2.id).map((r) => r.id), [x.id]);
});

test('Undo after a remote edit revived the parent or a child: the rest still comes back, nothing twice', async () => {
  const { s, sp, b, t } = await setup(['A', 'B']);
  await s.deleteSpace(sp.id);
  await s.applyRemoteMany('tasks', [{ ...t.A, title: 'A remote', updatedAt: FUTURE }]);
  await s.restoreSpace(sp.id);
  assert.deepEqual(titles(s, b.id, 'todo'), ['A remote', 'B']);
  await s.deleteSpace(sp.id);
  await s.applyRemoteMany('spaces', [{ ...sp, name: 'Renamed', updatedAt: FUTURE }]);
  await s.applyRemoteMany('boards', [{ ...b, updatedAt: FUTURE }]);
  assert.equal(s.state.tasks.length, 0);
  await s.restoreSpace(sp.id);
  assert.equal(s.state.spaces[0].name, 'Renamed');
  assert.equal(s.state.tasks.length, 2);
  await assert.rejects(s.restoreSpace(sp.id), err('NotFound'));
  // a cascade-deleted board whose space was revived elsewhere can be restored itself, with its tasks
  await s.deleteSpace(sp.id);
  await s.applyRemoteMany('spaces', [{ ...sp, updatedAt: '2095-01-01T00:00:00.000Z' }]);
  await s.restoreBoard(b.id);
  assert.equal(s.listTasks(b.id).length, 2);
});

test('export/import: only reachable records, always importable; old backups clear them; imports are queued', async () => {
  const { s, sp, b, t } = await setup(['A', 'B', 'C', 'D']);
  await s.deleteTask(t.D.id);
  await s.updateBoard(b.id, { labels: [{ id: 'l1', name: 'Soon', color: 'red' }] });
  await s.updateTask(t.B.id, { labelIds: ['l1'] });
  await s.updateBoard(b.id, { labels: [] }); // B keeps a dangling label id
  // from another device: a task in a column deleted here, and a task whose board never arrived
  await s.applyRemoteMany('tasks', [{ ...t.C, columnId: 'gone', updatedAt: FUTURE }, { ...t.A, id: 'orphan', boardId: 'missing' }]);
  await s.applyRemoteMany('boards', [{ ...b, id: 'orphan-board', spaceId: 'missing' }]);
  const json = s.exportJson();
  const other = (await fresh()).s;
  await other.importJson(json);
  assert.deepEqual(other.state.spaces.map((x) => x.id), [sp.id]);
  assert.deepEqual(other.state.boards.map((x) => x.id), [b.id]);
  assert.deepEqual(titles(other, b.id, 'todo'), ['A', 'B', 'C']);
  assert.equal((await other.outbox()).filter((o) => o.store === 'tasks').length, 3);
  const old = JSON.parse(json);
  for (const k of ['spaces', 'boards', 'tasks']) delete old[k];
  await other.importJson(JSON.stringify(old));
  assert.equal(other.state.spaces.length + other.state.boards.length + other.state.tasks.length, 0);
});

test('hasAnyRecords, queueAll and eraseAll cover the new stores', async () => {
  const { db, s } = await setup(['A']);
  assert.equal(await s.hasAnyRecords(), true);
  await clearOutbox(s);
  assert.equal(await s.queueAll(), 3);
  assert.deepEqual((await s.outbox()).map((o) => o.store).sort(), ['boards', 'spaces', 'tasks']);
  assert.equal((await s.pending()).every((p) => p.rec), true);
  await s.eraseAll();
  for (const k of ['spaces', 'boards', 'tasks']) assert.deepEqual(await getAll(db, k), []);
  assert.equal(await s.hasAnyRecords(), false);
});

test('demo: one space, one board, five tasks; never queued; anything added inside is demo too; clearDemo removes it all', async () => {
  const { db, s } = await fresh();
  const mine = await s.addSpace({ name: 'Mine' });
  await clearOutbox(s);
  await s.loadDemo(T);
  const demo = (k) => s.state[k].filter((r) => r.isDemo);
  assert.deepEqual([demo('spaces').map((x) => x.name), demo('boards').length, demo('tasks').length], [['Demo space'], 1, 5]);
  const b = demo('boards')[0];
  assert.deepEqual(validateSpace(demo('spaces')[0]), []);
  assert.deepEqual(validateBoard(b), []);
  for (const t of demo('tasks')) assert.deepEqual(validateTask(t, b), []);
  assert.ok(demo('tasks').some((t) => t.due) && demo('tasks').some((t) => !t.due));
  assert.equal((await s.addTask({ boardId: b.id, title: 'Added' })).isDemo, true);
  assert.equal((await s.addBoard({ spaceId: b.spaceId, name: 'Added' })).isDemo, true);
  await assert.rejects(s.updateBoard(b.id, { spaceId: mine.id }), err('InvalidBoard'), 'demo and real never mix');
  await s.deleteSpace(b.spaceId);
  await s.restoreSpace(b.spaceId);
  assert.deepEqual(await s.outbox(), []);
  await s.clearDemo();
  assert.deepEqual(s.state.spaces.map((x) => x.id), [mine.id]);
  assert.equal((await getAll(db, 'boards')).length + (await getAll(db, 'tasks')).length, 0);
});

test('demo: skipped when a live space already has its name', async () => {
  const { s } = await fresh();
  await s.addSpace({ name: 'demo SPACE' });
  await s.loadDemo(T);
  assert.equal(s.state.spaces.length, 1);
  assert.equal(s.state.boards.length + s.state.tasks.length, 0);
  assert.ok(s.state.accounts.length > 0);
});

test('updateBoard can move a board to another live space', async () => {
  const { s, b } = await setup(['A']);
  const sp2 = await s.addSpace({ name: 'Second' });
  const b2 = await s.addBoard({ spaceId: sp2.id, name: 'There' });
  await s.updateBoard(b.id, { spaceId: sp2.id });
  assert.deepEqual(s.listBoards(sp2.id).map((x) => x.id), [b2.id, b.id]);
  await assert.rejects(s.updateBoard(b.id, { spaceId: 'nope' }), err('NotFound'));
});

test('merge: a task done elsewhere in a column deleted here is open again everywhere (list, overdue, feed value, export)', async () => {
  const { s, b, t } = await setup(['A']);
  await s.deleteColumn(b.id, 'done');
  await s.applyRemoteMany('tasks', [{ ...t.A, columnId: 'done', due: '2027-03-01', doneAt: '2027-03-09T10:00:00.000Z', updatedAt: FUTURE }]);
  const cur = s.state.boards[0];
  const [raw] = s.state.tasks;
  const [x] = s.listTasks(b.id);
  assert.deepEqual([x.columnId, 'doneAt' in x, isOverdue(x, T)], ['todo', false, true]);
  assert.deepEqual([isDone(cur, raw), isOverdue(raw, T, cur), effectiveDoneAt(cur, raw)], [false, true, null]);
  assert.equal('doneAt' in JSON.parse(s.exportJson()).tasks[0], false);
});

test('merge: a task moved elsewhere into a column flagged done here is done everywhere', async () => {
  const { s, b, t } = await setup(['A']);
  await s.updateBoard(b.id, { columns: b.columns.map((c) => ({ ...c, done: c.id !== 'todo' })) });
  await s.applyRemoteMany('tasks', [{ ...t.A, columnId: 'doing', due: '2027-03-01', updatedAt: FUTURE }]);
  const cur = s.state.boards[0];
  const [raw] = s.state.tasks;
  const [x] = s.listTasks(b.id);
  assert.deepEqual([x.doneAt, isOverdue(x, T)], [FUTURE, false]);
  assert.deepEqual([isDone(cur, raw), isOverdue(raw, T, cur), effectiveDoneAt(cur, raw)], [true, false, FUTURE]);
  assert.equal(JSON.parse(s.exportJson()).tasks[0].doneAt, FUTURE);
});

test('restoreColumn also brings back tasks whose order was renumbered meanwhile', async () => {
  const { s, b, t } = await setup(['A', 'B']);
  await s.moveTask(t.B.id, { columnId: 'done' });
  const undo = await s.deleteColumn(b.id, 'done');
  const moved = s.state.tasks.find((x) => x.id === t.B.id);
  await s.applyRemoteMany('tasks', [{ ...moved, order: 'zz', updatedAt: FUTURE }]);
  await s.restoreColumn(undo);
  assert.deepEqual([titles(s, b.id, 'todo'), titles(s, b.id, 'done')], [['A'], ['B']]);
});

test('a hand-edited backup with malformed tombstones cannot break a later restore', async () => {
  const { s, b, t } = await setup(['A']);
  const json = JSON.parse(s.exportJson());
  const dead = { deletedAt: '2027-03-09T10:00:00.000Z', updatedAt: '2027-03-09T10:00:00.000Z' };
  json.boards = [{ ...json.boards[0], ...dead }];
  json.tasks = [{ ...json.tasks[0], ...dead, deletedWith: b.id }, { id: 'broken', boardId: b.id, deletedWith: b.id, ...dead }];
  await s.importJson(JSON.stringify(json));
  await s.restoreBoard(b.id);
  assert.deepEqual(s.listTasks(b.id).map((x) => x.id), [t.A.id]);
});

test('moveTask with an order key puts a task back exactly where it was, whatever moved meanwhile', async () => {
  const { s, b, t } = await setup(['A', 'B', 'C']);
  for (const x of ['A', 'B']) await s.moveTask(t[x].id, { columnId: 'done' });
  for (const x of ['A', 'B']) await s.moveTask(t[x].id, { columnId: 'todo', order: t[x].order });
  assert.deepEqual(titles(s, b.id, 'todo'), ['A', 'B', 'C']);
  assert.equal(s.state.tasks.find((x) => x.id === t.A.id).order, t.A.order);
  assert.equal(effectiveDoneAt(b, s.state.tasks.find((x) => x.id === t.A.id)), null);
  const c = counting(s);
  await s.moveTask(t.A.id, { columnId: 'todo', order: t.A.order }); // already there: no write
  assert.equal(c.n, 0);
  await assert.rejects(s.moveTask(t.A.id, { columnId: 'todo', order: '!' }), err('InvalidTask'));
});

test('addTask: a board another tab deleted, or changed, meanwhile is seen inside the write', async () => {
  const { db, s, b } = await setup();
  const other = await createStore(db); // a second tab, with its own memory
  await other.updateBoard(b.id, { columns: b.columns.filter((c) => c.id !== 'doing') });
  await assert.rejects(s.addTask({ boardId: b.id, title: 'A', columnId: 'doing' }), err('InvalidColumn'));
  const kept = await s.addTask({ boardId: b.id, title: 'B' });
  assert.equal(kept.columnId, 'todo');
  await other.reload();
  await other.deleteBoard(b.id);
  await assert.rejects(s.addTask({ boardId: b.id, title: 'C' }), err('NotFound'));
  assert.deepEqual((await getAll(db, 'tasks')).map((t) => t.title), ['B'], 'no task is left behind on a deleted board');
  assert.deepEqual((await getAll(db, 'boards')).map((x) => !!x.deletedAt), [true], 'and the deletion stands');
});
