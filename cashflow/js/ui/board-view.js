// Board view: columns side by side, cards moved by mouse, touch, keyboard (js/ui/dnd.js) or the menu on
// each card. On a phone the columns scroll sideways inside their own strip; the page never does.
import { h, icon, announce, readyAnnouncer } from './dom.js';
import { filteredView } from './filter-bar.js';
import { taskCard } from './task-card.js';
import { createDnd } from './dnd.js';
import { moveTaskTo } from './task-actions.js';
import { openTaskSheet } from './task-sheet.js';
import { openColumnSheet } from './column-sheet.js';
import { LIMITS } from '../todos.js';

let dnd = null;
let redraw = null; // a page redraw put off until the drag is over

/** For the render gate: true (and redraw later) while a card is being moved. */
export function holdRender(again) {
  if (!dnd?.active()) return false;
  redraw = again;
  return true;
}
const flush = () => { const again = redraw; redraw = null; again?.(); };

export const boardView = (ctx, current) => filteredView(ctx, current.id, (tasks, info) => columns(ctx, tasks, info));

function columns(ctx, tasks, { board, session, shown }) {
  const { store } = ctx;
  dnd?.cancel();
  readyAnnouncer();
  const groups = board.columns.map((c) => ({ ...c, tasks: tasks.filter((t) => t.columnId === c.id) }));
  const column = (c) => h('section', { class: 'board-col', 'aria-labelledby': `head-${c.id}` },
    h('div', { class: 'col-top' },
      h('h2', { id: `head-${c.id}`, class: 'col-head' }, h('span', { class: 'todo-wrap' }, c.name),
        h('span', { class: 'col-count' }, String(c.tasks.length), h('span', { class: 'visually-hidden' }, ` ${c.tasks.length === 1 ? 'task' : 'tasks'}${c.done ? ', marks tasks as done' : ''}`)),
        c.done && h('span', { class: 'col-done', title: 'Marks tasks as done' }, icon('check', { size: 18 }))),
      h('button', { type: 'button', id: `col-${c.id}`, class: 'icon-btn', 'aria-haspopup': 'dialog', 'aria-label': `Column options: ${c.name}`, onClick: () => openColumnSheet(store, board.id, c.id) }, icon('more', { size: 20 }))),
    h('ul', { class: 'col-cards', 'data-column': c.id, 'aria-labelledby': `head-${c.id}` }, c.tasks.map((t) => taskCard(ctx, t, board, { shown }))),
    !c.tasks.length && h('p', { class: 'col-empty muted' }, shown ? 'Nothing here matches the filters.' : 'No tasks here.'),
    h('button', { type: 'button', id: `add-${c.id}`, class: 'col-add', 'aria-haspopup': 'dialog', 'aria-label': `Add task to ${c.name}`, onClick: () => openTaskSheet(ctx, { boardId: board.id, defaults: { columnId: c.id } }) }, icon('plus', { size: 18 }), 'Add task'));

  const strip = h('div', { class: 'board-strip' },
    groups.map(column),
    h('div', { class: 'board-end' }, board.columns.length < LIMITS.columnsMax
      ? h('button', { type: 'button', id: 'add-column', class: 'btn', 'aria-haspopup': 'dialog', onClick: () => openColumnSheet(store, board.id) }, icon('plus', { size: 18 }), 'Add column')
      : h('p', { class: 'muted' }, `This board has ${LIMITS.columnsMax} columns, the most it can have.`)));
  const root = h('div', { class: 'board' },
    h('p', { id: 'dnd-help', hidden: true }, 'Press Space to pick it up, the arrow keys to move it, Space to drop it and Escape to cancel. Press Enter for a menu instead.'),
    strip);
  strip.addEventListener('scroll', () => { session.scrollLeft = strip.scrollLeft; }, { passive: true });
  queueMicrotask(() => { strip.scrollLeft = session.scrollLeft; }); // once it is on the page
  const titleOf = (id) => tasks.find((t) => t.id === id)?.title ?? 'Task';
  dnd = createDnd({
    root, scroller: strip, announce,
    columns: () => groups.map((c) => ({ id: c.id, name: c.name, ids: c.tasks.map((t) => t.id) })),
    titleOf,
    onMove: (id, to) => moveTaskTo(store, id, to, { shown, title: titleOf(id) }),
    onEnd: flush,
  });
  return root;
}
