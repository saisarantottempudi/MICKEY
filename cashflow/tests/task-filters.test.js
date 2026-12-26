// Filters, search and sorting for the board and table views (js/ui/task-filters.js). Pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFilters, isFiltering, activeFilters, NO_FILTERS, sortTasks } from '../js/ui/task-filters.js';
import { DEFAULT_COLUMNS } from '../js/todos.js';

const TODAY = '2026-05-20';
const task = (id, over = {}) => ({ id, title: `Task ${id}`, notes: '', priority: 'none', labelIds: [], checklist: [], columnId: 'todo', order: id, ...over });
const TASKS = [
  task('1', { title: 'Buy PAINT', priority: 'high', labelIds: ['quick'], due: '2026-05-19' }),
  task('2', { title: 'Call the plumber', priority: 'low', labelIds: ['quick', 'wait'], due: TODAY }),
  task('3', { title: 'Garden', due: '2026-05-27', checklist: [{ id: 'c', text: 'Paint the fence', done: false }] }),
  task('4', { title: 'Later', due: '2026-05-28', notes: 'paint' }),
  task('5', { title: 'Finished', columnId: 'done', due: '2026-05-01', doneAt: '2026-05-02T09:00:00.000Z', priority: 'high' }),
];
const ids = (f, tasks = TASKS) => applyFilters(tasks, f, TODAY).map((t) => t.id).join('');

test('nothing set: every task, same order, input untouched', () => {
  assert.equal(ids({}), '12345');
  assert.equal(ids(NO_FILTERS), '12345');
  assert.notEqual(applyFilters(TASKS, {}, TODAY), TASKS);
});

test('search: any case, title and checklist, not notes; every word must be found', () => {
  assert.equal(ids({ query: 'paint' }), '13');
  assert.equal(ids({ query: '  PLUMBER call ' }), '2');
  assert.equal(ids({ query: 'garden fence' }), '3');
  assert.equal(ids({ query: 'paint plumber' }), '');
  assert.equal(ids({ query: '.*' }), '');
  assert.equal(ids({ query: '   ' }), '12345');
});

test('labels and priorities: any of the chosen ones', () => {
  assert.equal(ids({ labelIds: ['wait'] }), '2');
  assert.equal(ids({ labelIds: ['wait', 'quick'] }), '12');
  assert.equal(ids({ priority: ['high'] }), '15');
  assert.equal(ids({ priority: ['low', 'none'] }), '234');
});

test('due: overdue leaves out done tasks; week is today and the next 7 days; none is no date', () => {
  assert.equal(ids({ due: 'overdue' }), '1');
  assert.equal(ids({ due: 'today' }), '2');
  assert.equal(ids({ due: 'week' }), '23');
  assert.equal(ids({ due: 'none' }, [...TASKS, task('6')]), '6');
});

test('different kinds combine with AND', () => {
  assert.equal(ids({ labelIds: ['quick'], priority: ['high'], due: 'overdue', query: 'paint' }), '1');
  assert.equal(ids({ labelIds: ['quick'], priority: ['high'], due: 'today' }), '');
});

test('active filters list one removable chip each, dropping labels the board no longer has', () => {
  const labels = [{ id: 'quick', name: 'Quick', color: 'green' }];
  const f = { labelIds: ['quick', 'gone'], priority: ['high'], due: 'none', query: 'fence' };
  const chips = activeFilters(f, labels);
  assert.deepEqual(chips.map((c) => c.text), ['Quick', 'High priority', 'No date', '“fence”']);
  assert.deepEqual(chips[0].without.labelIds, []);
  assert.deepEqual(chips[3].without, { labelIds: ['quick'], priority: ['high'], due: 'none', query: '' });
  assert.equal(isFiltering(f), true);
  assert.equal(isFiltering({ query: ' ' }), false);
  assert.equal(isFiltering(NO_FILTERS), false);
});

test('sort: column order, priority, due (undated last both ways), title; ties by board order; stable input', () => {
  const columns = DEFAULT_COLUMNS();
  const order = (key, dir) => sortTasks(TASKS, { key, dir }, columns).map((t) => t.id).join('');
  assert.equal(order('column', 'asc'), '12345');
  assert.equal(order('column', 'desc'), '51234');
  assert.equal(order('priority', 'desc'), '15234');
  assert.equal(order('priority', 'asc'), '34215');
  assert.equal(order('title', 'asc'), '12534');
  assert.equal(order('due', 'asc'), '51234');
  const undated = [task('0'), ...TASKS];
  for (const dir of ['asc', 'desc']) assert.equal(sortTasks(undated, { key: 'due', dir }, columns).at(-1).id, '0');
  assert.deepEqual(TASKS.map((t) => t.id).join(''), '12345');
});

test('sort by due: a time orders tasks within a day, untimed ones after', () => {
  const day = [task('a', { due: TODAY }), task('b', { due: TODAY, dueTime: '18:00' }), task('c', { due: TODAY, dueTime: '09:00' })];
  assert.equal(sortTasks(day, { key: 'due', dir: 'asc' }, DEFAULT_COLUMNS()).map((t) => t.id).join(''), 'cba');
});
