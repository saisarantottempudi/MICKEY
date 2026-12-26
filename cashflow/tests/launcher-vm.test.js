import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launcherStatus } from '../js/ui/launcher-vm.js';
import { homeViewModel } from '../js/ui/home-vm.js';
import { formatMoney } from '../js/format.js';
import { DEFAULT_COLUMNS } from '../js/todos.js';

const TODAY = '2026-05-20';
const EMPTY = { accounts: [], entries: [], rules: [], goals: [], habits: [], habitLogs: [], settings: {} };
const acc = (over = {}) => ({ id: 'a1', name: 'Current', type: 'current', currency: 'GBP', openingBalance: 120050, createdAt: '2026-01-01T00:00:00Z', ...over });
const habit = (id, over = {}) => ({ id, name: `Habit ${id}`, icon: 'walk', kind: 'manual', schedule: { type: 'daily' }, startDate: '2026-05-01', ...over });
const tick = (habitId, date = TODAY) => ({ id: `${habitId}:${date}`, habitId, date });

const safeStrings = (s) => {
  assert.deepEqual(Object.keys(s), ['cashflow', 'habits', 'todos']);
  for (const [k, v] of Object.entries(s)) {
    assert.deepEqual(Object.keys(v), ['line', 'detail'], k);
    for (const t of Object.values(v)) {
      assert.equal(typeof t, 'string');
      assert.ok(t.length > 0, k);
      assert.doesNotMatch(t, /NaN|undefined|null|Infinity|\[object/, `${k}: ${t}`);
    }
  }
};

test('launcherStatus: an empty app gives plain words, no figures', () => {
  const s = launcherStatus(EMPTY, TODAY);
  safeStrings(s);
  assert.deepEqual(s.cashflow, { line: 'Cashflow', detail: 'No accounts yet' });
  assert.deepEqual(s.habits, { line: 'Habit Tracker', detail: 'No habits yet' });
  assert.deepEqual(s.todos, { line: 'To-dos', detail: 'Nothing yet' });
});

test('launcherStatus: missing arrays, settings or broken amounts never throw or show NaN', () => {
  safeStrings(launcherStatus({}, TODAY));
  safeStrings(launcherStatus({ ...EMPTY, accounts: [acc({ openingBalance: NaN })] }, TODAY));
  safeStrings(launcherStatus({ ...EMPTY, accounts: [acc({ openingBalance: undefined })] }, TODAY));
  safeStrings(launcherStatus({ ...EMPTY, accounts: [acc()], settings: { rates: { GBP_INR: NaN } } }, TODAY));
});

test('launcherStatus: one module failing leaves the others readable', () => {
  const state = { ...EMPTY, accounts: [acc()], habits: [habit('h1')], get goals() { throw new Error('bad record'); } };
  const s = launcherStatus(state, TODAY);
  safeStrings(s);
  assert.equal(s.habits.detail, '0 of 1 done today');
  assert.deepEqual(s.cashflow, { line: 'Cashflow', detail: 'Open to see your money' }, 'plain words instead of a figure');
});

test('launcherStatus: cashflow shows the same safe-to-spend figure as Home, in the display currency', () => {
  for (const displayCurrency of ['GBP', 'INR']) {
    const state = { ...EMPTY, accounts: [acc()], settings: { displayCurrency } };
    const vm = homeViewModel(state, TODAY);
    assert.ok(vm.safeToSpend > 0);
    assert.equal(launcherStatus(state, TODAY).cashflow.detail, `${formatMoney(vm.safeToSpend, displayCurrency)} safe to spend`);
  }
});

test('launcherStatus: deleted accounts count as none', () => {
  const state = { ...EMPTY, accounts: [acc({ deletedAt: '2026-05-01T00:00:00Z' })] };
  assert.equal(launcherStatus(state, TODAY).cashflow.detail, 'No accounts yet');
});

test('launcherStatus: habits count today’s done out of today’s scheduled', () => {
  const of = (habits, habitLogs = []) => launcherStatus({ ...EMPTY, habits, habitLogs }, TODAY).habits.detail;
  const two = [habit('h1'), habit('h2')];
  assert.equal(of(two), '0 of 2 done today');
  assert.equal(of(two, [tick('h1')]), '1 of 2 done today');
  assert.equal(of(two, [tick('h1'), tick('h2')]), 'All 2 done today');
  assert.equal(of([habit('h1')], [tick('h1')]), 'All done today');
  assert.equal(of(two, [tick('h1', '2026-05-19')]), '0 of 2 done today');
  // 2026-05-20 is a Wednesday (2): a Monday-only habit is not due.
  assert.equal(of([habit('h1', { schedule: { type: 'weekdays', days: [0] } })]), 'Nothing scheduled today');
  assert.equal(of([habit('h1', { archived: true }), habit('h2', { deletedAt: 'x' })]), 'No habits yet');
});

test('launcherStatus: to-dos show counts from the To-dos view-model, never a title', () => {
  const T = '2026-05-01T09:00:00.000Z';
  const task = (id, due, over = {}) => ({ id, boardId: 'b', columnId: 'todo', title: 'Private title', notes: '', priority: 'none', labelIds: [], checklist: [], order: 'V', due, updatedAt: T, ...over });
  const state = {
    ...EMPTY,
    spaces: [{ id: 's', name: 'Private space', icon: 'folder', color: 'green', order: 'V' }],
    boards: [{ id: 'b', spaceId: 's', name: 'Private board', columns: DEFAULT_COLUMNS(), labels: [], order: 'V' }],
    tasks: [task('1', TODAY), task('2', TODAY), task('3', '2026-05-01'), task('4', TODAY, { columnId: 'done' })],
  };
  const s = launcherStatus(state, TODAY);
  safeStrings(s);
  assert.equal(s.todos.detail, '2 due today · 1 overdue');
  assert.doesNotMatch(JSON.stringify(s), /Private/);
  // A board the tile can't read must not take the launcher down.
  safeStrings(launcherStatus({ ...state, boards: [{ ...state.boards[0], columns: null }] }, TODAY));
});
