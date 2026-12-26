// Table view: the same tasks as rows. The heading in use says how it is sorted, and status, priority and
// date are edited from their cells in a sheet. On phones each row stacks (css/todos-board.css), so the
// roles are written out: changing display would otherwise take the table away from screen readers.
import { h, icon } from './dom.js';
import { filteredView } from './filter-bar.js';
import { SORTS, sortTasks } from './task-filters.js';
import { dueChip, labelChip, labelsOf } from './task-card.js';
import { openMoveSheet, openPrioritySheet, priorityMark } from './task-actions.js';
import { openTaskSheet } from './task-sheet.js';
import { PRIORITY_SHORT } from './todos-text.js';
import { columnOf } from '../todos.js';

const HEADS = [['title', 'Task'], ['column', 'Status'], ['priority', 'Priority'], ['due', 'Due'], [null, 'Labels']];

export const tableView = (ctx, current) => filteredView(ctx, current.id, (tasks, info) => table(ctx, tasks, info));

function table(ctx, tasks, info) {
  const { store, today } = ctx;
  const { board, session, total, clear } = info;
  if (!tasks.length) {
    return h('div', { class: 'todo-soon' }, h('p', null, total ? 'No tasks match the filters.' : 'This board has no tasks yet.'), total
      ? h('button', { type: 'button', class: 'btn', onClick: clear }, 'Clear all filters')
      : h('button', { type: 'button', id: 'add-first', class: 'btn', 'aria-haspopup': 'dialog', onClick: () => openTaskSheet(ctx, { boardId: board.id }) }, icon('plus', { size: 18 }), 'Add a task'));
  }
  const { sort } = session;
  const sortBy = (key) => () => {
    session.sort = { key, dir: sort.key !== key ? SORTS[key] : sort.dir === 'asc' ? 'desc' : 'asc' };
    session.refresh();
    document.getElementById(`sort-${key}`)?.focus({ preventScroll: true });
  };
  const head = ([key, name]) => h('th', { role: 'columnheader', scope: 'col', class: key ? null : 'is-labels', 'aria-sort': key && (sort.key !== key ? 'none' : sort.dir === 'asc' ? 'ascending' : 'descending') },
    key ? h('button', { type: 'button', id: `sort-${key}`, class: 'sort-btn', onClick: sortBy(key) }, name, h('span', { class: 'sort-mark' }, sort.key === key && icon(sort.dir === 'asc' ? 'up' : 'down', { size: 16 }))) : name);
  const cell = (cls, ...kids) => h('td', { role: 'cell', class: cls }, kids);
  const edit = (id, label, onClick, ...kids) => h('button', { type: 'button', id, class: 'cell-btn', 'aria-haspopup': 'dialog', 'aria-label': label, onClick }, kids);

  const row = (t) => {
    const column = columnOf(board, t);
    const labels = labelsOf(t, board);
    return h('tr', { role: 'row', id: `task-${t.id}`, class: t.doneAt ? 'is-done' : null },
      cell('is-title', h('button', { type: 'button', id: `open-${t.id}`, class: 'task-open', 'aria-haspopup': 'dialog', onClick: () => openTaskSheet(ctx, { taskId: t.id }) }, h('span', { class: 'task-title' }, t.title))),
      cell(null, edit(`status-${t.id}`, `Status: ${column.name}. Change status of ${t.title}`, () => openMoveSheet(store, t.id, { reorder: false }), column.done && icon('check', { size: 16 }), h('span', { class: 'todo-wrap' }, column.name))),
      cell(null, edit(`prio-${t.id}`, `Priority: ${PRIORITY_SHORT[t.priority]}. Change priority of ${t.title}`, () => openPrioritySheet(store, t.id), priorityMark(t.priority, PRIORITY_SHORT[t.priority]))),
      cell(null, edit(`due-${t.id}`, `Due: ${t.due ? dueChip(t, today).textContent : 'none'}. Change due date of ${t.title}`, () => openTaskSheet(ctx, { taskId: t.id, focus: 'due' }), t.due ? dueChip(t, today) : h('span', { class: 'muted' }, 'No date'))),
      cell(['is-labels', !labels.length && 'is-empty'], labels.map(labelChip)));
  };
  return h('table', { class: 'task-table', role: 'table', 'aria-label': `Tasks on ${board.name}` },
    h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, HEADS.map(head))),
    h('tbody', { role: 'rowgroup' }, sortTasks(tasks, sort, board.columns).map(row)));
}
