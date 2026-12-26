import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, parseTodosRoute, todosHref } from '../js/routes.js';
import {
  todosViewModel, todayTasks, todosDetail, groupByDay, dueText, spaceFromForm, boardFromForm, deleteImpact, impactText, STARTER_SPACES,
} from '../js/ui/todos-vm.js';
import { DEFAULT_COLUMNS, LIMITS, SPACE_ICONS, TODO_COLORS } from '../js/todos.js';

const TODAY = '2026-05-20';
const T = '2026-05-01T09:00:00.000Z';
const space = (id, over = {}) => ({ id, name: `Space ${id}`, icon: 'folder', color: 'green', order: 'V', updatedAt: T, ...over });
const board = (id, spaceId, over = {}) => ({ id, spaceId, name: `Board ${id}`, columns: DEFAULT_COLUMNS(), labels: [], order: 'V', updatedAt: T, ...over });
const task = (id, over = {}) => ({ id, boardId: 'b1', columnId: 'todo', title: `Task ${id}`, notes: '', priority: 'none', labelIds: [], checklist: [], order: 'V', updatedAt: T, ...over });
const state = (tasks = [], over = {}) => ({ spaces: [space('s1')], boards: [board('b1', 's1')], tasks, ...over });
const home = { boardId: null, view: 'board' };
const ids = (xs) => xs.map((x) => x.id);

test('parseTodosRoute: today, board and view forms; anything odd never throws', () => {
  assert.deepEqual(parseTodosRoute('#/todos'), { boardId: null, view: 'board' });
  assert.deepEqual(parseTodosRoute('#/todos/'), { boardId: null, view: 'board' });
  assert.deepEqual(parseTodosRoute('#/todos/b1'), { boardId: 'b1', view: 'board' });
  assert.deepEqual(parseTodosRoute('#/todos/b1?view=table'), { boardId: 'b1', view: 'table' });
  assert.deepEqual(parseTodosRoute('#/todos/b1?x=1&view=calendar'), { boardId: 'b1', view: 'calendar' });
  assert.deepEqual(parseTodosRoute('#/todos/b1?view=nope'), { boardId: 'b1', view: 'board' });
  assert.equal(parseTodosRoute('#/todos/b1?view=__proto__').view, 'board');
  assert.equal(parseTodosRoute('#/todos/%E0%A4%A').boardId, '%E0%A4%A'); // malformed escape
  assert.deepEqual(parseTodosRoute(undefined), { boardId: null, view: 'board' });
  assert.equal(parseRoute('#/todos/b1?view=table'), 'todos');
});

test('todosHref round-trips through parseTodosRoute', () => {
  assert.equal(todosHref(), '#/todos');
  assert.equal(todosHref('b1'), '#/todos/b1');
  assert.equal(todosHref('b1', 'table'), '#/todos/b1?view=table');
  for (const v of ['board', 'table', 'calendar']) assert.deepEqual(parseTodosRoute(todosHref('a-b_1', v)), { boardId: 'a-b_1', view: v });
});

test('empty and partial states never throw', () => {
  for (const s of [{}, undefined, { spaces: [], boards: [], tasks: [] }]) {
    const vm = todosViewModel(s, home, TODAY);
    assert.deepEqual(vm.spaces, []);
    assert.deepEqual(vm.today, { overdue: [], today: [], next7: [] });
    assert.equal(vm.current, null);
    assert.equal(vm.hasSpaces, false);
    assert.equal(vm.hasBoards, false);
    assert.equal(todosViewModel(s, { boardId: 'x', view: 'board' }, TODAY).missing.reason, 'unknown');
  }
  const vm = todosViewModel({ spaces: [space('s1')], boards: [], tasks: [] }, home, TODAY);
  assert.equal(vm.hasSpaces, true);
  assert.equal(vm.hasBoards, false);
  assert.deepEqual(vm.spaces[0].boards, []);
});

test('spaces and boards: by order then id, whatever order the store gives', () => {
  const spaces = [space('s3', { order: 'b' }), space('s2', { order: 'a' }), space('s1', { order: 'a' }), space('s4', { order: 'B' })];
  const boards = [board('b2', 's1', { order: 'z' }), board('b1', 's1', { order: 'z' }), board('b0', 's1', { order: 'Z' })];
  for (const flip of [false, true]) {
    const vm = todosViewModel({ spaces: flip ? [...spaces].reverse() : spaces, boards: flip ? [...boards].reverse() : boards, tasks: [] }, home, TODAY);
    assert.deepEqual(ids(vm.spaces), ['s4', 's1', 's2', 's3']); // code order, not locale order
    assert.deepEqual(ids(vm.spaces[1].boards), ['b0', 'b1', 'b2']);
  }
});

test('buckets: overdue, today, next 7 days (tomorrow to today + 7); later and undated are only counted', () => {
  const vm = todosViewModel(state([
    task('old', { due: '2026-05-01' }), task('yest', { due: '2026-05-19' }), task('now', { due: TODAY, dueTime: '00:01' }),
    task('tom', { due: '2026-05-21' }), task('d7', { due: '2026-05-27' }), task('d8', { due: '2026-05-28' }), task('none'),
  ]), home, TODAY);
  assert.deepEqual(ids(vm.today.overdue), ['old', 'yest']);
  assert.deepEqual(ids(vm.today.today), ['now']);
  assert.deepEqual(ids(vm.today.next7), ['tom', 'd7']);
  assert.deepEqual(vm.counts, { overdue: 2, today: 1, next7: 2, later: 1, undated: 1, open: 7 });
});

test('buckets cross month and year ends', () => {
  const vm = todosViewModel(state([task('a', { due: '2027-01-02' }), task('b', { due: '2027-01-07' }), task('c', { due: '2026-12-30' })]), home, '2026-12-31');
  assert.deepEqual(ids(vm.today.next7), ['a', 'b']);
  assert.deepEqual(ids(vm.today.overdue), ['c']);
});

test('done follows the column, never the raw doneAt', () => {
  const vm = todosViewModel(state([
    task('done', { columnId: 'done', due: TODAY }), // no doneAt after a merge: still done
    task('stale', { due: '2026-05-19', doneAt: T }), // doneAt left behind: still open and overdue
    task('lost', { columnId: 'gone', due: TODAY, doneAt: T }), // unknown column = first column
  ]), home, TODAY);
  assert.deepEqual(ids(vm.today.overdue), ['stale']);
  assert.deepEqual(ids(vm.today.today), ['lost']);
  assert.equal(vm.counts.open, 2);
  assert.equal(vm.spaces[0].boards[0].open, 2);
  assert.equal(vm.spaces[0].boards[0].done, 1);
});

test('tasks whose board or space is deleted, archived or missing are left out everywhere', () => {
  const due = { due: TODAY };
  const s = {
    spaces: [space('s1'), space('sa', { archived: true }), space('sd', { deletedAt: T })],
    boards: [board('b1', 's1'), board('ba', 's1', { archived: true }), board('bd', 's1', { deletedAt: T }), board('bsa', 'sa'), board('bsd', 'sd'), board('bnone', 'nowhere')],
    tasks: [task('ok', due), task('dead', { ...due, deletedAt: T }), ...['ba', 'bd', 'bsa', 'bsd', 'bnone', 'missing'].map((b) => task(`t-${b}`, { ...due, boardId: b }))],
  };
  const vm = todosViewModel(s, home, TODAY);
  assert.deepEqual(ids(vm.today.today), ['ok']);
  assert.equal(vm.counts.open, 1);
  assert.deepEqual(ids(vm.spaces), ['s1']);
  assert.deepEqual(ids(vm.spaces[0].boards), ['b1']);
  assert.deepEqual(ids(todayTasks(s, TODAY).today), ['ok']);
  // Archived things stay reachable: the archived space, and the archived board of a live space.
  assert.deepEqual(ids(vm.archived.spaces), ['sa']);
  assert.deepEqual(vm.archived.boards.map((b) => [b.id, b.spaceName]), [['ba', 'Space s1']]);
});

test('a day lists timed tasks first by time, then priority, then title, then id', () => {
  const list = [
    task('z', { title: 'Alpha' }), task('y', { title: 'Alpha' }), task('hi', { title: 'Zed', priority: 'high' }), task('lo', { title: 'Beta', priority: 'low' }),
    task('late', { dueTime: '18:00' }), task('early', { dueTime: '09:00' }),
  ].map((t) => ({ ...t, due: TODAY }));
  const want = ['early', 'late', 'hi', 'lo', 'y', 'z'];
  assert.deepEqual(ids(todosViewModel(state(list), home, TODAY).today.today), want);
  assert.deepEqual(ids(todosViewModel(state([...list].reverse()), home, TODAY).today.today), want);
});

test('items carry what a row shows and the first done column', () => {
  const s = state([task('t', { due: TODAY, dueTime: '18:00', priority: 'high' })], {
    boards: [board('b1', 's1', { columns: [{ id: 'a', name: 'A', done: false }, { id: 'c', name: 'C', done: true }, { id: 'd', name: 'D', done: true }] })],
  });
  const [i] = todosViewModel(s, home, TODAY).today.today;
  assert.deepEqual({ ...i }, {
    id: 't', title: 'Task t', due: TODAY, dueTime: '18:00', priority: 'high', overdue: false, boardId: 'b1', boardName: 'Board b1',
    spaceName: 'Space s1', spaceIcon: 'folder', spaceColor: 'green', isDemo: false, doneColumnId: 'c',
  });
  const noDone = state([task('t', { due: TODAY })], { boards: [board('b1', 's1', { columns: DEFAULT_COLUMNS().map((c) => ({ ...c, done: false })) })] });
  assert.equal(todosViewModel(noDone, home, TODAY).today.today[0].doneColumnId, null);
});

test('current: the board on the route with its view and space', () => {
  const vm = todosViewModel(state([task('t'), task('u', { columnId: 'done' })]), { boardId: 'b1', view: 'table' }, TODAY);
  assert.equal(vm.missing, null);
  assert.equal(vm.current.id, 'b1');
  assert.equal(vm.current.view, 'table');
  assert.equal(vm.current.space.id, 's1');
  assert.equal(vm.current.open, 1);
  assert.equal(vm.current.done, 1);
});

test('current: unknown, deleted and archived boards say which, without throwing', () => {
  const s = { spaces: [space('s1'), space('sa', { archived: true })], boards: [board('b1', 's1', { archived: true }), board('b2', 'sa'), board('b3', 's1', { deletedAt: T })], tasks: [] };
  const of = (boardId) => todosViewModel(s, { boardId, view: 'board' }, TODAY);
  for (const id of ['nope', '__proto__', 'constructor', 'b3', '']) if (id) { assert.equal(of(id).current, null, id); assert.equal(of(id).missing.reason, 'unknown', id); }
  assert.deepEqual(of('b1').missing, { reason: 'archived', store: 'boards', id: 'b1', name: 'Board b1' });
  assert.deepEqual(of('b2').missing, { reason: 'archived', store: 'spaces', id: 'sa', name: 'Space sa' });
});

test('demo: flagged on the space, its boards and its tasks', () => {
  const vm = todosViewModel(state([task('t', { due: TODAY, isDemo: true })], { spaces: [space('s1', { isDemo: true })], boards: [board('b1', 's1', { isDemo: true })] }), { boardId: 'b1', view: 'board' }, TODAY);
  assert.equal(vm.spaces[0].isDemo, true);
  assert.equal(vm.spaces[0].boards[0].isDemo, true);
  assert.equal(vm.current.isDemo, true);
  assert.equal(vm.today.today[0].isDemo, true);
  assert.equal(vm.hasDemo, true);
  assert.equal(todosViewModel(state(), home, TODAY).hasDemo, false);
});

test('todosDetail (launcher): honest counts, no titles, never NaN', () => {
  const of = (tasks, over) => todosDetail(state(tasks, over), TODAY);
  const t = (id, due, over) => task(id, { due, title: 'SECRET', ...over });
  assert.equal(todosDetail({}, TODAY), 'Nothing yet');
  assert.equal(of([], { boards: [] }), 'No boards yet');
  const away = { archived: true };
  assert.equal(of([], { spaces: [space('s1', away)] }), 'No active boards'); // its boards are only put away
  assert.equal(of([], { boards: [board('b1', 's1', away)] }), 'No active boards');
  assert.equal(of([], { spaces: [space('s1', away)], boards: [] }), 'No active boards');
  assert.equal(of([], { boards: [board('b1', 'gone')] }), 'No boards yet'); // hidden, not archived
  assert.equal(of([]), 'Nothing due today');
  assert.equal(of([t('a', '2026-05-21')]), 'Nothing due today');
  assert.equal(of([t('a', TODAY)]), '1 due today');
  assert.equal(of([t('a', '2026-05-01')]), '1 overdue');
  assert.equal(of([t('a', TODAY), t('b', TODAY), t('c', TODAY), t('d', '2026-05-01')]), '3 due today · 1 overdue');
  assert.equal(of([t('a', TODAY, { columnId: 'done' })]), 'Nothing due today');
});

test('groupByDay: one group per date, in order', () => {
  const g = groupByDay([{ id: 'a', due: '2026-05-21' }, { id: 'b', due: '2026-05-21' }, { id: 'c', due: '2026-05-24' }]);
  assert.deepEqual(g.map((x) => [x.date, ids(x.items)]), [['2026-05-21', ['a', 'b']], ['2026-05-24', ['c']]]);
  assert.deepEqual(groupByDay([]), []);
});

test('dueText: plain words near today, the date (with its year when it differs) otherwise', () => {
  assert.equal(dueText({ due: '2026-05-19' }, TODAY), 'Yesterday');
  assert.equal(dueText({ due: TODAY, dueTime: '18:00' }, TODAY), 'Today, 18:00');
  assert.equal(dueText({ due: '2026-05-21' }, TODAY), 'Tomorrow');
  assert.equal(dueText({ due: '2026-05-01' }, TODAY), '1 May');
  assert.equal(dueText({ due: '2025-12-30' }, TODAY), '30 Dec 2025');
});

test('spaceFromForm: trims, limits, and refuses a name another live space has', () => {
  const s = { spaces: [space('s1', { name: 'Personal' }), space('s2', { name: 'Old', archived: true }), space('s3', { name: 'Gone', deletedAt: T })] };
  const f = (over) => ({ name: 'New one', icon: 'star', color: 'blue', ...over });
  assert.deepEqual(spaceFromForm(f({ name: '  New   one ' }), s), { ok: true, rec: { name: 'New one', icon: 'star', color: 'blue' } });
  assert.match(spaceFromForm(f({ name: '   ' }), s).error, /name/i);
  assert.equal(spaceFromForm(f({ name: 'x'.repeat(LIMITS.spaceName) }), s).ok, true);
  assert.match(spaceFromForm(f({ name: 'x'.repeat(LIMITS.spaceName + 1) }), s).error, new RegExp(`${LIMITS.spaceName}`));
  assert.match(spaceFromForm(f({ name: ' personal' }), s).error, /already have a space called “Personal”/);
  assert.match(spaceFromForm(f({ name: 'OLD' }), s).error, /archived/i);
  assert.equal(spaceFromForm(f({ name: 'Gone' }), s).ok, true);
  assert.equal(spaceFromForm(f({ name: 'PERSONAL' }), s, 's1').ok, true); // its own name, other case
  assert.equal(spaceFromForm(f({ name: 'a\0b' }), s).ok, false);
  // Two devices can create the same name: each must stay editable while the name is unchanged.
  const twins = { spaces: [space('a', { name: 'Same' }), space('b', { name: 'Same' })] };
  assert.equal(spaceFromForm(f({ name: 'Same' }), twins, 'a').ok, true);
});

test('boardFromForm: name limits and a live space of the same kind', () => {
  const s = { spaces: [space('s1'), space('sd', { isDemo: true }), space('gone', { deletedAt: T })], boards: [board('b1', 's1')] };
  assert.deepEqual(boardFromForm({ name: ' My  board ', spaceId: 's1' }, s), { ok: true, rec: { name: 'My board', spaceId: 's1' } });
  assert.equal(boardFromForm({ name: '', spaceId: 's1' }, s).field, 'name');
  assert.equal(boardFromForm({ name: 'x'.repeat(LIMITS.boardName + 1), spaceId: 's1' }, s).field, 'name');
  assert.equal(boardFromForm({ name: 'x', spaceId: 'gone' }, s).field, 'spaceId');
  assert.equal(boardFromForm({ name: 'x', spaceId: 'sd' }, s, 'b1').field, 'spaceId'); // real board, demo space
});

test('deleteImpact counts exactly what the store takes along (archived and done included)', () => {
  const s = {
    spaces: [space('s1'), space('s2')],
    boards: [board('b1', 's1'), board('b2', 's1', { archived: true }), board('b3', 's2'), board('bx', 's1', { deletedAt: T })],
    tasks: [task('a'), task('b', { columnId: 'done' }), task('c', { boardId: 'b2' }), task('d', { boardId: 'b3' }), task('e', { deletedAt: T })],
  };
  assert.deepEqual(deleteImpact(s, 'spaces', 's1'), { boards: 2, tasks: 3 });
  assert.deepEqual(deleteImpact(s, 'boards', 'b1'), { boards: 0, tasks: 2 });
  assert.equal(impactText('spaces', { boards: 2, tasks: 3 }), 'This also deletes the 2 boards and 3 tasks in it.');
  assert.equal(impactText('spaces', { boards: 1, tasks: 0 }), 'This also deletes the 1 board in it. It has no tasks.');
  assert.equal(impactText('spaces', { boards: 0, tasks: 0 }), 'It has no boards or tasks.');
  assert.equal(impactText('boards', { boards: 0, tasks: 1 }), 'This also deletes the 1 task on it.');
  assert.equal(impactText('boards', { boards: 0, tasks: 0 }), 'It has no tasks.');
});

test('starters: three suggestions the validators accept', () => {
  assert.deepEqual(STARTER_SPACES.map((s) => s.name), ['Job search', 'Move', 'Personal']);
  for (const s of STARTER_SPACES) {
    assert.ok(SPACE_ICONS.includes(s.icon) && TODO_COLORS.includes(s.color));
    assert.equal(spaceFromForm(s, { spaces: [] }).ok, true);
  }
});
