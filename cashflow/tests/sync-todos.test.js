// To-dos (spaces > boards > tasks) sync like every other record, through the fake backend: push / pull
// order, two-device convergence, tombstones, refused remote rows, orphans, erase, merge counts.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SYNC_TABLES, tableOf, storeOf, friendlyError } from '../js/sync.js';
import { TABLES, SyncError } from '../js/supabase-lite.js';
import { compareOrder, countOrphans, groupByColumn } from '../js/todos.js';
import { mergeCounts } from '../js/settings-logic.js';
import { syncRecordProblems } from '../js/backup-validate.js';
import { FAKE_TABLES } from '../scripts/fake-backend.mjs';
import { backendWithUser, device, later, acct, EMAIL, PW, EMAIL_B } from './sync-helpers.js';

const TODO = ['spaces', 'boards', 'tasks'];
const byId = (a, b) => (a.id < b.id ? -1 : 1);
const all = (d) => Object.fromEntries(TODO.map((s) => [s, [...d.store.state[s]].sort(byId)]));
const titles = (d, boardId, col) => d.store.listTasks(boardId).filter((t) => !col || t.columnId === col).map((t) => t.title);
/** Write a server row as-is, bypassing every check. */
function putter(backend, d) {
  const uid = d.client.session().userId;
  let n = Date.now();
  return (t, id, data, o = {}) => {
    const at = new Date(n++).toISOString();
    backend.tables[t].set(`${uid}|${id}`, { user_id: uid, id, data: { id, ...data }, updated_at: at, deleted_at: null, synced_at: at, ...o });
  };
}
const SPACE = { name: 'Home', icon: 'home', color: 'green', order: 'V' };
const BOARD = { spaceId: 's1', name: 'Plan', columns: [{ id: 'todo', name: 'To do', done: false }, { id: 'done', name: 'Done', done: true }], labels: [], order: 'V' };
const TASK = { boardId: 'b1', columnId: 'todo', title: 'Buy milk', notes: '', priority: 'none', labelIds: [], checklist: [], order: 'V' };

async function pair() {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  const space = await A.store.addSpace({ name: 'Home' });
  const board = await A.store.addBoard({ spaceId: space.id, name: 'Plan' });
  const tasks = [];
  for (const title of ['One', 'Two', 'Three']) tasks.push(await A.store.addTask({ boardId: board.id, title }));
  await A.sync.push();
  await B.sync.pull();
  await later();
  /** Both devices send and fetch until neither has anything new. */
  const converge = async () => { for (const d of [A, B, A, B]) await d.sync.syncNow(); };
  const same = () => {
    assert.deepEqual(all(A), all(B));
    for (const d of [A, B]) assert.equal(d.sync.status(), 'synced');
    for (const b of A.store.state.boards) assert.deepEqual(A.store.listTasks(b.id), B.store.listTasks(b.id));
  };
  return { backend, A, B, space, board, tasks, converge, same };
}

test('to-do tables: in every table list, parents before children, after the habit tables', () => {
  assert.deepEqual(SYNC_TABLES.slice(-5), ['habits', 'habit_logs', ...TODO]);
  for (const list of [TABLES, FAKE_TABLES]) assert.deepEqual([...list].sort(), [...SYNC_TABLES].sort());
  for (const t of TODO) { assert.equal(storeOf(t), t); assert.equal(tableOf(t), t); }
  assert.ok(!SYNC_TABLES.includes('calendar_feeds'), 'the calendar link is not a synced record');
});

test('outbox items for spaces, boards and tasks are pushed (never discarded), parents first', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const s = await A.store.addSpace({ name: 'Home' });
  const b = await A.store.addBoard({ spaceId: s.id, name: 'Plan' });
  const t = await A.store.addTask({ boardId: b.id, title: 'One' });
  await A.store.updateSpace(s.id, { name: 'House' }); // the space is now the newest outbox item
  assert.deepEqual((await A.store.outbox()).map((o) => o.store).sort(), ['boards', 'spaces', 'tasks']);
  await A.sync.push();
  assert.deepEqual(A.client.reqs('upsert').map((c) => c.table), TODO);
  assert.deepEqual(await A.store.outbox(), []);
  const uid = A.client.session().userId;
  for (const [table, rec] of [['spaces', s], ['boards', b], ['tasks', t]]) {
    assert.deepEqual(backend.tables[table].get(`${uid}|${rec.id}`).data, A.store.getRecord(table, rec.id));
  }
  // A failed push keeps them queued.
  await A.store.updateTask(t.id, { title: 'Two' });
  A.client.hooks.before = (kind) => { if (kind === 'upsert') throw new SyncError('server', 'down'); };
  await A.sync.push();
  assert.deepEqual((await A.store.outbox()).map((o) => o.id), [`tasks:${t.id}`]);
});

test('two devices converge: create, edit, move, delete and restore across spaces, boards and tasks', async () => {
  const { backend, A, B, space, board, tasks, converge, same } = await pair();
  const selects = B.client.reqs('select').map((c) => c.table);
  assert.deepEqual(selects.filter((t) => TODO.includes(t)).slice(-3), TODO);
  assert.deepEqual(titles(B, board.id), ['One', 'Two', 'Three']);

  // Move between and within columns; the done column completes the task on both.
  await B.store.moveTask(tasks[0].id, { columnId: 'done' });
  await B.store.moveTask(tasks[2].id, { afterId: tasks[1].id });
  await converge(); same();
  assert.deepEqual(titles(A, board.id, 'todo'), ['Three', 'Two']);
  assert.ok(A.store.listTasks(board.id).find((t) => t.id === tasks[0].id).doneAt);

  // Edit a task, rename the board, move the board to a second space.
  await later();
  await A.store.updateTask(tasks[1].id, { title: 'Two b', due: '2027-01-05', dueTime: '09:30', checklist: [{ text: 'x' }] });
  const other = await A.store.addSpace({ name: 'Work' });
  await A.store.updateBoard(board.id, { name: 'Plans', spaceId: other.id });
  await converge(); same();
  assert.deepEqual(B.store.listBoards(other.id).map((b) => b.name), ['Plans']);

  // One task deleted on its own, then its whole space: tombstones reach A; Undo on B brings back only the latter.
  await later();
  await B.store.deleteTask(tasks[1].id);
  await B.store.deleteSpace(other.id);
  await converge(); same();
  assert.deepEqual([A.store.state.boards.length, A.store.state.tasks.length], [0, 0]);
  assert.equal(A.store.getRecord('tasks', tasks[0].id).deletedWith, other.id);
  assert.equal([...backend.tables.tasks.values()].filter((r) => r.deleted_at).length, 3);
  await later();
  await A.store.restoreSpace(other.id); // Undo works on the device that did not delete, too
  await converge(); same();
  assert.deepEqual(titles(B, board.id).sort(), ['One', 'Three']);
  await B.store.restoreTask(tasks[1].id);
  await later();
  await B.store.deleteBoard(board.id);
  await converge(); same();
  await later();
  await B.store.restoreBoard(board.id);
  await converge(); same();
  assert.deepEqual(titles(A, board.id).sort(), ['One', 'Three', 'Two b']);
  assert.equal(countOrphans(A.store.state), 0);
  assert.equal(A.store.state.spaces.some((s) => s.id === space.id), true);
});

test('concurrent moves: the same task moved twice ends in one place; two tasks dropped in the same gap sort by id', async () => {
  const { A, B, board, tasks, converge, same } = await pair();
  // Same task, different columns: the later move wins on both devices, nothing is lost or doubled.
  await A.store.moveTask(tasks[0].id, { columnId: 'doing' });
  await later(5);
  await B.store.moveTask(tasks[0].id, { columnId: 'done' });
  await converge(); same();
  assert.deepEqual(titles(A, board.id, 'done'), ['One']);
  assert.equal(A.store.state.tasks.length, 3);

  // Different tasks into the same empty column: equal order keys, so the id decides.
  await later();
  await A.store.moveTask(tasks[1].id, { columnId: 'doing' });
  await B.store.moveTask(tasks[2].id, { columnId: 'doing' });
  await converge(); same();
  const doing = A.store.listTasks(board.id).filter((t) => t.columnId === 'doing');
  assert.equal(doing[0].order, doing[1].order);
  assert.deepEqual(doing.map((t) => t.id), [tasks[1].id, tasks[2].id].sort());
  // Dropping a third one between the two equals renumbers the column, and that converges as well.
  await later();
  await B.store.moveTask(tasks[0].id, { columnId: 'doing', beforeId: doing[0].id });
  await converge(); same();
  assert.deepEqual(A.store.listTasks(board.id).map((t) => t.id), [doing[0].id, tasks[0].id, doing[1].id]);
});

test('random concurrent edits on two devices converge with no task lost', async () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const { A, B, space, board, converge, same } = await pair();
  const created = new Set(A.store.state.tasks.map((t) => t.id));
  const expected = new Set(['NotFound', 'InvalidColumn']); // the other device got there first
  for (let i = 0; i < 120; i++) {
    const d = rnd(2) ? A : B;
    const list = d.store.listTasks(board.id);
    const t = list[rnd(list.length || 1)];
    try {
      const op = rnd(8);
      if (op === 0) created.add((await d.store.addTask({ boardId: board.id, title: `T${i}` })).id);
      else if (op <= 3 && t) await d.store.moveTask(t.id, { columnId: ['todo', 'doing', 'done'][rnd(3)], beforeId: list[rnd(list.length)].id });
      else if (op === 4 && t) await d.store.updateTask(t.id, { title: `E${i}` });
      else if (op === 5 && t) { await d.store.deleteTask(t.id); if (rnd(2)) await d.store.restoreTask(t.id); }
      else if (op === 6) { await d.store.deleteBoard(board.id); if (rnd(2)) await d.sync.syncNow(); await d.store.restoreBoard(board.id); }
      else await d.sync.syncNow();
    } catch (e) { if (!expected.has(e.message)) throw e; }
  }
  await later();
  await converge(); same();
  for (const d of [A, B]) {
    for (const id of created) assert.ok(d.store.getRecord('tasks', id), 'still stored (live or tombstone)');
    for (const s of TODO) for (const r of d.store.state[s]) assert.deepEqual(syncRecordProblems(s, r), []);
    const b = d.store.getRecord('boards', board.id);
    assert.equal([...groupByColumn(b, d.store.state.tasks).values()].flat().length, d.store.state.tasks.length);
  }
  assert.equal(A.store.state.spaces[0].id, space.id);
});

test('a task whose board is not on this device is kept, counted as an orphan, and shown once the board arrives', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const put = putter(backend, A);
  put('tasks', 't1', TASK);
  put('boards', 'b2', { ...BOARD, spaceId: 'nowhere' });
  put('tasks', 't2', { ...TASK, boardId: 'b2' });
  await A.sync.pull();
  assert.equal(A.sync.status(), 'synced');
  assert.deepEqual(A.store.state.tasks.map((t) => t.id).sort(), ['t1', 't2'], 'kept as received');
  assert.equal(A.sync.info().ignored, 0, 'valid, so not refused');
  assert.equal(A.sync.info().orphans, 3, 'both tasks and the board without a space');
  assert.deepEqual(A.store.listTasks('b1'), []);
  assert.deepEqual(JSON.parse(A.store.exportJson()).tasks, []);
  await assert.rejects(A.store.updateTask('t1', { title: 'x' }), /NotFound/);
  await A.sync.syncNow();
  assert.ok(backend.tables.tasks.size === 2 && [...backend.tables.tasks.values()].every((r) => !r.deleted_at), 'never deleted on the server');
  put('spaces', 's1', SPACE);
  put('boards', 'b1', BOARD);
  await A.sync.pull();
  assert.deepEqual(titles(A, 'b1'), ['Buy milk']);
  assert.equal(A.sync.info().orphans, 2);
});

test('a task edited while its board was deleted elsewhere is an orphan on both devices; Undo shows it with the edit', async () => {
  const { A, B, board, tasks, converge, same } = await pair();
  await A.store.deleteBoard(board.id);
  await later(5);
  await B.store.updateTask(tasks[0].id, { title: 'One edited' });
  await converge(); same();
  for (const d of [A, B]) assert.equal(d.sync.info().orphans, 1);
  await A.store.restoreBoard(board.id);
  await converge(); same();
  assert.deepEqual(titles(B, board.id), ['One edited', 'Two', 'Three']);
  assert.equal(B.sync.info().orphans, 0);
});

test('invalid remote rows are ignored and counted; valid ones are applied', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const put = putter(backend, A);
  put('spaces', 's1', SPACE);
  put('boards', 'b1', BOARD);
  put('tasks', 't1', TASK);
  const bad = [
    ['spaces', { ...SPACE, icon: 'rocket' }],
    ['spaces', { ...SPACE, name: 'x'.repeat(41) }],
    ['spaces', { ...SPACE, isDemo: true }],
    ['spaces', JSON.parse(`{"name":"P","icon":"home","color":"green","order":"V","__proto__":{"polluted":true}}`)],
    ['boards', { ...BOARD, columns: [BOARD.columns[0]] }],
    ['boards', { ...BOARD, labels: [{ id: 'constructor', name: 'L', color: 'red' }] }],
    ['boards', { ...BOARD, spaceId: undefined }],
    ['boards', { ...BOARD, order: 7 }],
    ['tasks', { ...TASK, title: 'nul\0' }],
    ['tasks', { ...TASK, notes: 'lone \ud800' }],
    ['tasks', { ...TASK, extra: { deep: ['\udc00'] } }],
    ['tasks', { ...TASK, extra: { 'k\0': 1 } }],
    ['tasks', { ...TASK, checklist: [{ id: 'c', text: 'x', done: false, prototype: 1 }] }],
    ['tasks', { ...TASK, due: '2027-02-30' }],
    ['tasks', { ...TASK, createdAt: 'yesterday' }],
    ['tasks', { ...TASK, doneAt: 5 }],
    ['tasks', TASK, { updated_at: 'soon' }],
    ['tasks', TASK, { deleted_at: 'infinity' }],
    ['tasks', TASK, { updated_at: new Date(Date.now() + 3 * 864e5).toISOString() }],
  ];
  bad.forEach(([t, data, o], i) => put(t, `bad${i}`, data, o));
  put('tasks', '__proto__', TASK);
  put('tasks', 'a b', TASK);
  await A.sync.pull();
  assert.deepEqual(TODO.map((s) => A.store.state[s].map((r) => r.id)), [['s1'], ['b1'], ['t1']]);
  assert.equal(A.sync.info().ignored, bad.length + 2);
  assert.match(A.sync.info().lastError, /records from the cloud were ignored/);
  assert.equal({}.polluted, undefined);
});

test('malformed remote tombstones are refused like live rows, so they can never break Undo', async () => {
  const { backend, A, space, board, tasks } = await pair();
  await A.store.deleteSpace(space.id);
  await A.sync.push();
  await later(5);
  const put = putter(backend, A);
  const dead = { deleted_at: new Date().toISOString() };
  const w = { deletedWith: space.id };
  put('tasks', tasks[0].id, { ...w }, dead); // would replace a good tombstone with nothing usable
  put('tasks', 'x1', { ...TASK, ...w, boardId: board.id, labelIds: null }, dead);
  put('tasks', 'x2', { ...TASK, ...w, boardId: board.id, title: '\0' }, dead);
  put('boards', board.id, { ...BOARD, ...w, spaceId: space.id, columns: null }, dead);
  put('boards', 'x3', { ...BOARD, ...w, spaceId: space.id, labels: 'none' }, dead);
  put('boards', 'x4', { ...BOARD, spaceId: space.id, deletedWith: { toString: 1 } }, dead);
  put('spaces', space.id, { ...w, name: 5 }, dead);
  put('tasks', 'ok', { ...TASK, ...w, boardId: board.id, title: 'From elsewhere', order: 'z' }, dead); // a good one
  await A.sync.pull();
  assert.equal(A.sync.info().ignored, 7);
  await A.store.restoreSpace(space.id);
  assert.deepEqual(titles(A, board.id), ['One', 'Two', 'Three', 'From elsewhere']);
  await A.store.deleteBoard(board.id);
  await A.store.restoreBoard(board.id);
  assert.equal(A.store.listTasks(board.id).length, 4);
  for (const s of TODO) for (const r of A.store.state[s]) assert.deepEqual(syncRecordProblems(s, r), []);
});

test('a malformed server copy that beats a push is reported, not adopted', async () => {
  const { backend, A, tasks } = await pair();
  const put = putter(backend, A);
  const ahead = new Date(Date.now() + 60_000).toISOString();
  await A.store.updateTask(tasks[0].id, { title: 'Mine' });
  put('tasks', tasks[0].id, { title: null }, { updated_at: ahead, deleted_at: ahead });
  await A.sync.push();
  assert.equal(A.store.getRecord('tasks', tasks[0].id).title, 'Mine');
  assert.equal(A.sync.info().ignored, 1);
});

test('erase while to-dos are being pulled: nothing is written afterwards', async () => {
  for (const at of TODO) {
    const { backend, B, board } = await pair();
    const C = await device(backend, { signedIn: false });
    let erased = false;
    C.client.hooks.before = async (kind, table) => {
      if (kind === 'select' && table === at && !erased) { erased = true; await C.store.eraseAll(); }
    };
    await C.sync.signIn(EMAIL, PW);
    assert.ok(erased);
    assert.deepEqual(TODO.map((s) => C.store.state[s].length), [0, 0, 0], `erased during ${at}`);
    assert.equal(C.sync.signedIn(), false);
    assert.equal(B.store.listTasks(board.id).length, 3, 'other devices keep their data');
  }
});

test('an erased device gets everything back on the next sign-in, and erasing deletes nothing in the cloud', async () => {
  const { backend, A, board } = await pair();
  const { eraseThisDevice } = await import('../js/sync.js');
  await eraseThisDevice(A.store, A.sync, A.client.storage);
  assert.equal(A.store.state.tasks.length, 0);
  assert.equal([...backend.tables.tasks.values()].filter((r) => !r.deleted_at).length, 3);
  assert.equal((await A.sync.signIn(EMAIL, PW)).needsConfirm, false);
  assert.deepEqual(titles(A, board.id), ['One', 'Two', 'Three']);
});

test('merge questions count to-dos: a device holding only to-dos is asked, for its own and for another account', async () => {
  const { backend, A } = await pair();
  backend.addUser(EMAIL_B, PW);
  const C = await device(backend, { signedIn: false });
  await C.store.addSpace({ name: 'Local' });
  const own = await C.sync.signIn(EMAIL, PW);
  assert.equal(own.needsConfirm, true);
  assert.deepEqual([own.local.spaces, own.local.boards, own.local.tasks], [1, 0, 0]);
  assert.deepEqual([own.remote.spaces, own.remote.boards, own.remote.tasks], [1, 1, 3]);
  await A.sync.signOut();
  const foreign = await A.sync.signIn(EMAIL_B, PW);
  assert.equal(foreign.foreign, true);
  assert.deepEqual([foreign.local.tasks, foreign.remote.tasks], [3, 0]);
  // Agreeing copies the to-dos into that account.
  await A.sync.confirmMerge();
  const uidB = A.client.session().userId;
  assert.equal(backend.count(uidB, 'tasks'), 3);
  assert.equal(mergeCounts({ accounts: 1, entries: 2, rules: 0, goals: 1, habits: 0, spaces: 1, boards: 2, tasks: 1 }),
    '1 account, 2 entries, 0 repeating items, 1 goal, 0 habits, 1 space, 2 boards and 1 task');
});

test('demo to-dos never leave the device', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.loadDemo('2027-03-10');
  await A.store.addTask({ boardId: A.store.state.boards[0].id, title: 'In a demo board' });
  await A.sync.push();
  for (const t of TODO) assert.equal(backend.tables[t].size, 0, t);
  assert.equal(A.sync.info().orphans, 0);
});

test('missing to-do tables on the server: the status says to run schema.sql again; nothing queued is lost and money still pushes', async () => {
  for (const t of TODO) {
    const backend = backendWithUser();
    const A = await device(backend);
    const s = await A.store.addSpace({ name: 'Home' });
    const b = await A.store.addBoard({ spaceId: s.id, name: 'Plan' });
    await A.store.addTask({ boardId: b.id, title: 'One' });
    await A.store.addAccount(acct());
    A.client.hooks.before = (kind, table) => { if (table === t) throw new SyncError('schema', 'missing table', 404); };
    await A.sync.syncNow();
    assert.equal(A.sync.status(), 'error');
    assert.equal(A.sync.info().lastError, friendlyError({ code: 'schema' }));
    assert.match(A.sync.info().lastError, /Run supabase\/schema\.sql again \(new tables\)/);
    await A.sync.push();
    assert.equal(backend.tables.accounts.size, 1);
    assert.ok((await A.store.outbox()).some((o) => o.store === t));
    A.client.hooks.before = null; // the owner ran the file
    await A.sync.syncNow();
    assert.equal(A.sync.status(), 'synced');
    assert.deepEqual(TODO.map((x) => backend.tables[x].size), [1, 1, 1]);
  }
});

test('countOrphans: live, non-demo records without a live parent', () => {
  const st = {
    spaces: [{ id: 's' }], boards: [{ id: 'b', spaceId: 's' }, { id: 'lost', spaceId: 'gone' }],
    tasks: [{ id: '1', boardId: 'b' }, { id: '2', boardId: 'lost' }, { id: '3', boardId: 'nope' }, { id: '4', boardId: 'nope', isDemo: true }],
  };
  assert.equal(countOrphans(st), 3);
  assert.equal(countOrphans({ spaces: [], boards: [], tasks: [] }), 0);
  assert.deepEqual([{ order: 'V', id: 'b' }, { order: 'V', id: 'a' }].sort(compareOrder).map((x) => x.id), ['a', 'b']);
});

test('missing to-do tables: one sync still pushes money and habits, and still applies what the older tables hold', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  await B.store.addAccount(acct({ name: 'From B' }));
  await B.sync.syncNow();
  const space = await A.store.addSpace({ name: 'Home' });
  await A.store.addAccount(acct({ name: 'From A' }));
  await A.store.addHabit({ name: 'Walk', icon: 'walk', kind: 'manual', schedule: { type: 'daily' }, startDate: '2026-05-01' });
  A.client.hooks.before = (kind, table) => { if (TODO.includes(table)) throw new SyncError('schema', 'missing table', 404); };
  await A.sync.syncNow();
  assert.deepEqual([backend.tables.accounts.size, backend.tables.habits.size, backend.tables.spaces.size], [2, 1, 0]);
  assert.deepEqual(A.store.state.accounts.map((a) => a.name).sort(), ['From A', 'From B']);
  assert.deepEqual([A.sync.status(), A.sync.info().lastError], ['error', friendlyError({ code: 'schema' })]);
  assert.deepEqual((await A.store.outbox()).map((o) => o.recordId), [space.id], 'only what has no table yet still waits');
  A.client.hooks.before = null; // the owner ran the file
  await A.sync.syncNow();
  assert.deepEqual([A.sync.status(), backend.tables.spaces.size, (await A.store.outbox()).length], ['synced', 1, 0]);
});

test('missing tables in the middle: the ones after them sync too, in both directions', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  const B = await device(backend);
  await B.store.addSpace({ name: 'From B' });
  await B.sync.syncNow();
  await A.store.addHabit({ name: 'Walk', icon: 'walk', kind: 'manual', schedule: { type: 'daily' }, startDate: '2026-05-01' });
  await A.store.addSpace({ name: 'From A' });
  A.client.hooks.before = (kind, table) => { if (table.startsWith('habit')) throw new SyncError('schema', 'missing table', 404); };
  await A.sync.syncNow();
  assert.equal(backend.tables.spaces.size, 2);
  assert.equal(A.store.state.spaces.length, 2);
  assert.equal(A.sync.status(), 'error');
});

test('any other failure of a pull still stops the sync before it pushes', async () => {
  const backend = backendWithUser();
  const A = await device(backend);
  await A.store.addAccount(acct());
  A.client.hooks.before = (kind, table) => { if (table === 'goals' && kind === 'select') throw new SyncError('server', 'x', 500); };
  await A.sync.syncNow();
  assert.deepEqual([backend.tables.accounts.size, A.sync.status()], [0, 'error']);
});
