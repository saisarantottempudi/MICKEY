// A task on the board: a slip of paper with its handle at the spine. The handle drags (or, pressed,
// opens the Move to… menu), the middle opens the task, the button on the right moves it without dragging.
import { h, icon } from './dom.js';
import { dueText } from './todos-vm.js';
import { priorityMark, openMoveSheet } from './task-actions.js';
import { openTaskSheet } from './task-sheet.js';
import { PRIORITY_NAMES } from './todos-text.js';
import { toneOf } from './space-icons.js';
import { isOverdue } from '../todos.js';

/** "Overdue: 3 May" with a warning sign, or just the date. t must be settled. */
export function dueChip(t, today) {
  const late = isOverdue(t, today);
  return h('span', { class: ['due-chip', late && 'is-late', !late && !t.doneAt && t.due === today && 'is-today'] },
    icon(late ? 'alert' : 'calendar', { size: 14 }), late ? `Overdue: ${dueText(t, today)}` : dueText(t, today));
}

export const labelChip = (l) => h('span', { class: 'label-chip', 'data-tone': toneOf(l.color) }, l.name);
export const labelsOf = (t, board) => board.labels.filter((l) => t.labelIds.includes(l.id));

export function taskCard(ctx, t, board, { shown = null } = {}) {
  const done = t.checklist.filter((c) => c.done).length;
  const menu = () => openMoveSheet(ctx.store, t.id, { shown });
  const labels = labelsOf(t, board);
  const meta = [
    t.priority !== 'none' && priorityMark(t.priority, PRIORITY_NAMES[t.priority]),
    t.due && dueChip(t, ctx.today),
    t.checklist.length > 0 && h('span', { class: 'check-count' }, icon('todos', { size: 14 }), h('span', { 'aria-hidden': 'true' }, `${done}/${t.checklist.length}`),
      h('span', { class: 'visually-hidden' }, `${done} of ${t.checklist.length} checklist items done`)),
  ].filter(Boolean);
  return h('li', { id: `task-${t.id}`, class: ['task-card', t.doneAt && 'is-done'], 'data-task': t.id },
    h('button', { type: 'button', id: `grip-${t.id}`, class: 'task-grip', 'aria-label': `Move ${t.title}`, 'aria-describedby': 'dnd-help', onClick: menu }, icon('grip', { size: 20 })),
    h('button', { type: 'button', id: `open-${t.id}`, class: 'task-open', 'aria-haspopup': 'dialog', onClick: () => openTaskSheet(ctx, { taskId: t.id }) },
      h('span', { class: 'task-title' }, t.title),
      meta.length > 0 && h('span', { class: 'task-meta' }, meta),
      labels.length > 0 && h('span', { class: 'task-meta' }, labels.map(labelChip))),
    h('button', { type: 'button', id: `move-${t.id}`, class: 'icon-btn task-move', 'aria-haspopup': 'dialog', 'aria-label': `Move to…: ${t.title}`, onClick: menu }, icon('move', { size: 18 })));
}
