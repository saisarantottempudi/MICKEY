// To-dos pure logic (js/todos.js): order keys, validators, grouping, done/overdue; plus the same
// validators as used by backup import and sync (js/backup-validate.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_COLUMNS, PRIORITIES, LIMITS, SPACE_ICONS, TODO_COLORS, orderBetween, compareOrder,
  validateSpace, validateBoard, validateTask, groupByColumn, isOverdue, isDone, settleTask, effectiveDoneAt,
} from '../js/todos.js';
import { syncRecordProblems, validateBackup } from '../js/backup-validate.js';

const TS = '2027-03-10T10:00:00.000Z';
const space = (o = {}) => ({ id: 's1', name: 'Garden', icon: SPACE_ICONS[0], color: TODO_COLORS[0], order: 'V', updatedAt: TS, ...o });
const board = (o = {}) => ({ id: 'b1', spaceId: 's1', name: 'Plan', columns: DEFAULT_COLUMNS(), labels: [{ id: 'l1', name: 'Soon', color: TODO_COLORS[1] }], order: 'V', updatedAt: TS, ...o });
const task = (o = {}) => ({ id: 't1', boardId: 'b1', columnId: 'todo', title: 'Water plants', notes: '', priority: 'none', labelIds: [], checklist: [], order: 'V', updatedAt: TS, ...o });
const cols = (k) => Array.from({ length: k }, (_, i) => ({ id: `c${i}`, name: `C${i}`, done: false }));
const VALIDATE = { spaces: validateSpace, boards: validateBoard, tasks: validateTask };
const ok = (s, r) => {
  assert.deepEqual(VALIDATE[s](r), [], JSON.stringify(r));
  assert.deepEqual(syncRecordProblems(s, r), [], JSON.stringify(r));
};
const bad = (s, r) => {
  assert.ok(VALIDATE[s](r).length > 0, `expected a problem: ${JSON.stringify(r)}`);
  assert.ok(syncRecordProblems(s, r).length > 0, `expected a sync problem: ${JSON.stringify(r)}`);
};

// ---------------------------------------------------------------- order keys
test('orderBetween: strictly between, deterministic, open ends', () => {
  const m = orderBetween(null, null);
  assert.equal(orderBetween(null, null), m);
  assert.ok(orderBetween(null, m) < m);
  assert.ok(orderBetween(m, null) > m);
  for (const [a, b] of [['V', 'W'], ['V', 'V1'], ['V', 'V01'], ['1', '2'], ['z', 'z1'], ['0001', '1'], ['Az', 'B'], ['A', 'Azz']]) {
    const k = orderBetween(a, b);
    assert.ok(a < k && k < b, `${a} < ${k} < ${b}`);
  }
  assert.ok(orderBetween(null, '1') < '1');
  assert.ok(orderBetween(null, '0001') < '0001');
  assert.ok(orderBetween('zzz', null) > 'zzz');
});

test('orderBetween: refuses equal, reversed and malformed keys (never returns an equal key)', () => {
  for (const [a, b] of [['V', 'V'], ['W', 'V'], ['', null], ['V0', null], ['a b', null], [null, '0'], [5, null], [null, {}]]) {
    assert.throws(() => orderBetween(a, b), /InvalidOrder/, JSON.stringify([a, b]));
  }
});

test('orderBetween: 1000 random inserts stay strictly ordered with no equal keys', () => {
  let seed = 42;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const list = [];
  for (let i = 0; i < 1000; i++) {
    const at = rnd(list.length + 1);
    list.splice(at, 0, orderBetween(list[at - 1] ?? null, list[at] ?? null));
  }
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1] < list[i], `${list[i - 1]} < ${list[i]}`);
  assert.equal(new Set(list).size, 1000);
  assert.ok(Math.max(...list.map((k) => k.length)) < 20);
});

test('orderBetween: bounded growth for 200 same-spot inserts, 1000 appends and 1000 prepends', () => {
  let hi = 'W';
  for (let i = 0; i < 200; i++) hi = orderBetween('V', hi);
  assert.ok(hi.length <= 45, `after a: ${hi.length}`);
  let lo = 'V';
  for (let i = 0; i < 200; i++) lo = orderBetween(lo, 'W');
  assert.ok(lo.length <= 45, `before b: ${lo.length}`);
  let end = null;
  let start = null;
  for (let i = 0; i < 1000; i++) {
    const e = orderBetween(end, null);
    assert.ok(end === null || e > end);
    end = e;
    const s = orderBetween(null, start);
    assert.ok(start === null || s < start);
    start = s;
  }
  assert.ok(end.length <= 20 && start.length <= 20, `${end.length} ${start.length}`);
});

// ---------------------------------------------------------------- validators
test('defaults: three columns, last one done, a fresh copy each time', () => {
  assert.deepEqual(DEFAULT_COLUMNS().map((c) => [c.name, c.done]), [['To do', false], ['Doing', false], ['Done', true]]);
  DEFAULT_COLUMNS()[0].name = 'changed';
  assert.equal(DEFAULT_COLUMNS()[0].name, 'To do');
  assert.deepEqual([...PRIORITIES], ['none', 'low', 'medium', 'high']);
});

test('spaces: valid and malformed', () => {
  ok('spaces', space());
  ok('spaces', space({ archived: true, name: 'x'.repeat(40), someFutureField: 1 }));
  for (const o of [{ name: '' }, { name: '  ' }, { name: 'x'.repeat(41) }, { name: 5 }, { icon: 'rocket-ship' }, { icon: undefined }, { color: '#fff' },
    { order: '' }, { order: 'a0' }, { order: 1 }, { order: undefined }, { order: 'z'.repeat(LIMITS.order + 1) }, { archived: 'yes' },
    { id: 'a:b' }, { id: '' }, { id: '__proto__' }, { id: 'constructor' }, { createdAt: 'yesterday' }]) bad('spaces', space(o));
  assert.ok(validateSpace(null).length && validateSpace([]).length && validateSpace('x').length);
});

test('boards: columns 2 to 8, labels up to 12, unique safe ids', () => {
  ok('boards', board());
  ok('boards', board({ columns: cols(2), labels: [] }));
  ok('boards', board({ columns: cols(8) }));
  const labels = (k) => Array.from({ length: k }, (_, i) => ({ id: `l${i}`, name: 'x'.repeat(24), color: TODO_COLORS[0] }));
  ok('boards', board({ labels: labels(12) }));
  for (const o of [{ name: '' }, { name: 'x'.repeat(61) }, { spaceId: undefined }, { spaceId: 'prototype' }, { spaceId: 'a:b' },
    { columns: cols(1) }, { columns: cols(9) }, { columns: 'x' }, { columns: undefined }, { columns: [null, null] },
    { columns: [...cols(2), { id: 'c0', name: 'Twin', done: false }] },
    { columns: [...cols(2), { id: 'x', name: 'x'.repeat(31), done: false }] },
    { columns: [...cols(2), { id: 'x', name: 'X' }] },
    { columns: [...cols(2), { id: '__proto__', name: 'X', done: false }] },
    { labels: labels(13) }, { labels: undefined }, { labels: [{ id: 'l', name: 'x'.repeat(25), color: TODO_COLORS[0] }] },
    { labels: [{ id: 'l', name: 'L', color: 'nope' }] }, { labels: [labels(1)[0], labels(1)[0]] }]) bad('boards', board(o));
});

test('tasks: fields, limits and real dates', () => {
  ok('tasks', task());
  ok('tasks', task({ title: 'x'.repeat(200), notes: 'n'.repeat(2000), priority: 'high', due: '2028-02-29', dueTime: '23:59', labelIds: ['l1'], doneAt: TS }));
  const item = (i) => ({ id: `i${i}`, text: 'x'.repeat(120), done: i % 2 === 0 });
  ok('tasks', task({ checklist: Array.from({ length: 30 }, (_, i) => item(i)) }));
  for (const o of [{ title: '' }, { title: ' ' }, { title: 'x'.repeat(201) }, { title: undefined }, { notes: 'n'.repeat(2001) }, { notes: 4 },
    { priority: 'urgent' }, { priority: undefined }, { due: '2027-02-29' }, { due: '10/03/2027' }, { due: 20270310 }, { due: '' },
    { due: '2027-03-10', dueTime: '24:00' }, { due: '2027-03-10', dueTime: '9:30' }, { due: '2027-03-10', dueTime: '12:60' }, { dueTime: '09:30' },
    { boardId: undefined }, { boardId: 'a:b' }, { columnId: '' }, { columnId: '__proto__' }, { labelIds: 'l1' }, { labelIds: ['l1', 'l1'] }, { labelIds: [3] },
    { labelIds: Array.from({ length: 13 }, (_, i) => `l${i}`) },
    { checklist: Array.from({ length: 31 }, (_, i) => item(i)) }, { checklist: [{ id: 'i', text: 'x'.repeat(121), done: false }] },
    { checklist: [{ id: 'i', text: '', done: false }] }, { checklist: [{ id: 'i', text: 'a' }] }, { checklist: [item(1), item(1)] }, { checklist: [null] },
    { order: '' }, { doneAt: 'soon' }, { doneAt: '2027-03-10' }]) bad('tasks', task(o));
});

test('tasks: with the board given, unknown column and label ids are refused', () => {
  assert.deepEqual(validateTask(task({ labelIds: ['l1'] }), board()), []);
  assert.match(validateTask(task({ columnId: 'nope' }), board())[0], /column/);
  assert.match(validateTask(task({ labelIds: ['l1', 'nope'] }), board())[0], /label/);
  assert.match(validateTask(task({ boardId: 'other' }), board())[0], /board/);
  assert.ok(validateTask(task(), {}).length > 0, 'a malformed board never throws');
});

test('dangerous keys anywhere are refused', () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const inject = (rec) => JSON.parse(JSON.stringify(rec).replace(/^\{/, `{"${key}":{"x":1},`));
    bad('spaces', inject(space()));
    bad('boards', inject(board()));
    bad('tasks', inject(task()));
    bad('boards', board({ columns: [inject(cols(1)[0]), ...cols(3).slice(1)] }));
    bad('tasks', task({ checklist: [inject({ id: 'i', text: 'a', done: false })] }));
  }
});

test('sync: demo records and bad timestamps are refused, tombstones pass', () => {
  for (const [s, r] of [['spaces', space], ['boards', board], ['tasks', task]]) {
    assert.ok(syncRecordProblems(s, r({ isDemo: true })).length);
    assert.ok(syncRecordProblems(s, r({ updatedAt: 'x' })).length);
    assert.deepEqual(syncRecordProblems(s, r({ deletedAt: TS, deletedWith: 's1' })), []);
  }
});

// ---------------------------------------------------------------- view helpers
test('groupByColumn: every column in board order, sorted by order then id, other boards and deleted tasks left out', () => {
  const g = groupByColumn(board(), [
    task({ id: 'b', order: 'V' }), task({ id: 'c', order: 'B' }), task({ id: 'a', order: 'V' }), task({ id: 'd', order: 'a' }),
    task({ id: 'x', boardId: 'other' }), task({ id: 'y', deletedAt: TS }), task({ id: 'z', columnId: 'done' }), task({ id: 'lost', columnId: 'gone', order: 'z' }),
  ]);
  assert.deepEqual([...g.keys()], ['todo', 'doing', 'done']);
  assert.deepEqual(g.get('todo').map((t) => t.id), ['c', 'a', 'b', 'd', 'lost'], 'unknown column falls back to the first');
  assert.deepEqual(g.get('doing'), []);
  assert.deepEqual(g.get('done').map((t) => t.id), ['z']);
  assert.ok(compareOrder({ id: 'a', order: 'a' }, { id: 'b', order: 'B' }) > 0, 'code order, not locale order');
});

test('isDone / isOverdue / settleTask', () => {
  assert.equal(isDone(board(), task({ columnId: 'done' })), true);
  assert.equal(isDone(board(), task()), false);
  assert.equal(isDone(board(), task({ columnId: 'gone' })), false);
  const T = '2027-03-10';
  assert.equal(isOverdue(task({ due: '2027-03-09' }), T), true);
  assert.equal(isOverdue(task({ due: T, dueTime: '00:01' }), T), false);
  assert.equal(isOverdue(task(), T), false);
  assert.equal(isOverdue(task({ due: '2027-03-09', doneAt: TS }), T), false);
  const s = settleTask(board(), task({ columnId: 'gone', labelIds: ['l1', 'x'], doneAt: TS }));
  assert.deepEqual([s.columnId, s.labelIds, 'doneAt' in s], ['todo', ['l1'], false]);
  assert.equal(settleTask(board(), task({ columnId: 'done' })).doneAt, TS);
});

test('effectiveDoneAt is the one rule for done: it agrees with isDone, settleTask and isOverdue(board) whatever doneAt says', () => {
  const later = '2027-03-11T08:00:00.000Z';
  for (const columnId of ['todo', 'doing', 'done', 'gone']) {
    for (const doneAt of [undefined, TS]) {
      const t = task({ columnId, due: '2027-03-01', updatedAt: later, ...(doneAt ? { doneAt } : {}) });
      const at = effectiveDoneAt(board(), t);
      const label = `${columnId} ${doneAt}`;
      assert.equal(at !== null, isDone(board(), t), label);
      assert.equal(at, isDone(board(), t) ? doneAt ?? later : null, label);
      assert.equal(settleTask(board(), t).doneAt ?? null, at, label);
      assert.equal(isOverdue(t, '2027-03-10', board()), at === null, label);
    }
  }
});

test('text that Postgres jsonb refuses (NUL, lone surrogates) is refused everywhere; emoji are fine', () => {
  ok('tasks', task({ title: 'Plant \u{1F331}', notes: 'line\nline \u{1F469}\u200D\u{1F33E}' }));
  for (const x of ['a\0b', 'a\uD83C', '\uDF31b', '\uDF31\uD83C']) {
    bad('spaces', space({ name: x }));
    bad('boards', board({ name: x }));
    bad('boards', board({ columns: [{ id: 'c', name: x, done: false }, ...cols(2)] }));
    bad('boards', board({ labels: [{ id: 'l', name: x, color: TODO_COLORS[0] }] }));
    bad('tasks', task({ title: x }));
    bad('tasks', task({ notes: x }));
    bad('tasks', task({ checklist: [{ id: 'i', text: x, done: false }] }));
  }
});

// ---------------------------------------------------------------- backup files
test('backup: malformed to-do tombstones are left out, good ones kept', () => {
  const dead = { deletedAt: TS };
  const v = file({
    spaces: [space(), { id: 's2', ...dead }], boards: [board(dead), { id: 'b2', spaceId: 's1', ...dead }],
    tasks: [task({ ...dead, deletedWith: 'b1' }), { id: 't2', boardId: 'b1', deletedWith: 'b1', ...dead }, task({ id: 't3', deletedAt: 5 })],
  });
  assert.equal(v.ok, true, v.errors.join());
  assert.deepEqual([v.backup.spaces, v.backup.boards, v.backup.tasks].map((l) => l.map((r) => r.id)), [['s1'], ['b1'], ['t1']]);
});

const base = { version: 1, exportedAt: TS, accounts: [], entries: [], rules: [], goals: [], settings: [] };
const file = (o) => validateBackup(JSON.stringify({ ...base, ...o }));

test('backup: old files without the arrays are fine; new arrays are counted', () => {
  const old = file({});
  assert.equal(old.ok, true);
  for (const k of ['spaces', 'boards', 'tasks']) { assert.deepEqual(old.backup[k], []); assert.equal(old.counts[k], 0); }
  const v = file({ spaces: [space()], boards: [board()], tasks: [task(), task({ id: 't2', deletedAt: TS })] });
  assert.equal(v.ok, true, v.errors.join());
  assert.deepEqual([v.counts.spaces, v.counts.boards, v.counts.tasks], [1, 1, 1]);
  assert.equal(file({ tasks: {} }).ok, false);
});

test('backup: every reference must resolve inside the file', () => {
  const err = (o, re) => { const v = file(o); assert.equal(v.ok, false); assert.match(v.errors[0], re); };
  err({ boards: [board()] }, /^Board 1: space not in this file/);
  err({ spaces: [space()], tasks: [task()] }, /^Task 1: board not in this file/);
  err({ spaces: [space()], boards: [board()], tasks: [task({ columnId: 'nope' })] }, /^Task 1: column/);
  err({ spaces: [space()], boards: [board()], tasks: [task({ labelIds: ['nope'] })] }, /^Task 1: label/);
  err({ spaces: [space({ name: '' })] }, /^Space 1: name/);
  err({ spaces: [space()], boards: [board({ columns: 7 })], tasks: [task()] }, /^Board 1: /);
});
