// The task sheet: everything about one task, for a new one or an existing one. Rules are in task-form.js.
// Closing it with edits asks first; leaving the page (Back, a link) can't be stopped, so the edits are
// kept as a draft in memory and come back when the task is opened again.
import { h, icon, chips, openSheet, toast } from './dom.js';
import { recOf, formOf, taskFromForm, changedFields, copyTitle } from './task-form.js';
import { fieldErrors, toggleChips, discardGuard, checklistEditor } from './task-sheet-parts.js';
import { findTask, openBoardOf, neighbourOf, deleteTaskWithUndo, priorityMark } from './task-actions.js';
import { boardSession, applyFilters } from './task-filters.js';
import { openLabelsSheet } from './labels-sheet.js';
import { refocusId } from './todos-actions.js';
import { refocusOpener, uid } from './entry-sheet-parts.js';
import { short, PRIORITY_SHORT } from './todos-text.js';
import { LIMITS, PRIORITIES, columnOf } from '../todos.js';
import { parseTodosRoute, todosHref } from '../routes.js';

const drafts = new Map(); // task id, or 'new:<board id>' -> {base, form}
const isEmptyDate = (el) => !el.value && !el.validity?.badInput;

/**
 * Open a task, or a new one: openTaskSheet(ctx, {taskId}) or openTaskSheet(ctx, {boardId, defaults}).
 * ctx {store, today}. defaults: any of columnId, due, dueTime, priority, labelIds, title (they don't
 * count as edits). focus: 'due' puts the cursor there.
 */
export function openTaskSheet(ctx, { taskId = null, boardId = null, defaults = {}, focus = null } = {}) {
  const { store } = ctx;
  const found = taskId ? findTask(store, taskId) : null;
  const board = found?.board ?? openBoardOf(store, boardId);
  if (!board) { toast(taskId ? 'That task is no longer here.' : 'That board is no longer here.'); return; }
  const task = found?.task ?? null;
  const opener = document.activeElement;
  const key = taskId ?? `new:${board.id}`;
  const draft = drafts.get(key);
  const base = draft?.base ?? formOf(task ?? { columnId: board.columns[0].id, ...defaults }, board);
  const start = draft?.form ?? base;
  let close = () => {};
  let saving = false;
  let settled = false; // saved, deleted or discarded: nothing left to lose
  let nextFocus = null;
  let labelIds = [...start.labelIds];
  let priority = start.priority;

  // ---- fields
  const ids = Object.fromEntries(['title', 'notes', 'status', 'prio', 'due', 'time', 'labels', 'check'].map((k) => [k, uid(`task-${k}`)]));
  const input = (id, props) => { const el = h('input', { id, class: 'input', ...props }); return el; };
  const title = input(ids.title, { type: 'text', maxlength: LIMITS.title, autocomplete: 'off', value: start.title, autofocus: !task && !focus, required: true, 'aria-required': 'true', onInput: () => errors.clear('title') });
  const notes = h('textarea', { id: ids.notes, class: 'input', rows: 3, maxlength: LIMITS.notes, onInput: () => errors.clear('notes') });
  notes.value = start.notes;
  const status = h('select', { id: ids.status, class: 'input', onChange: () => errors.clear('columnId') });
  const paintStatus = (b, value) => {
    status.replaceChildren(...b.columns.map((c) => h('option', { value: c.id, selected: c.id === value }, c.name)));
    status.value = b.columns.some((c) => c.id === value) ? value : b.columns[0].id;
  };
  paintStatus(board, start.columnId);
  const due = input(ids.due, { type: 'date', value: start.due, autofocus: focus === 'due', onInput: () => { errors.clear('due', 'dueTime'); paintTime(); } });
  const time = input(ids.time, { type: 'time', value: start.dueTime, onInput: () => { errors.clear('dueTime'); paintTime(); } });
  // Shown with a date. A time already there stays visible when the date goes, so it is never dropped unseen.
  const timeField = h('div', { class: 'field time-field' }, h('label', { class: 'field-label', for: ids.time }, 'Time ', h('span', { class: 'optional' }, '(optional)')), time);
  const paintTime = () => { timeField.hidden = isEmptyDate(due) && isEmptyDate(time); };
  paintTime();
  const checklist = checklistEditor(start.checklist, () => errors.clear('checklist'));
  const errors = fieldErrors({ title, columnId: status, priority: null, due, dueTime: time, checklist: checklist.input, notes, form: null });
  const labelBox = h('div', { class: 'label-pick' });
  function paintLabels() {
    const { labels } = store.state.boards.find((b) => b.id === board.id) ?? board;
    labelBox.replaceChildren(
      labels.length ? toggleChips({ labelledby: ids.labels, options: labels.map((l) => ({ value: l.id, label: l.name, tone: l.color })), chosen: labelIds, onToggle: (id, on) => { labelIds = on ? [...labelIds, id] : labelIds.filter((x) => x !== id); } })
        : h('p', { class: 'field-help' }, 'This board has no labels yet.'),
      h('button', { type: 'button', class: 'btn-link', 'aria-haspopup': 'dialog', onClick: () => openLabelsSheet(store, board.id, paintLabels) }, labels.length ? 'Edit labels' : 'Create a label'));
  }
  paintLabels();

  const collect = () => ({
    title: title.value, notes: notes.value, columnId: status.value, priority, due: due.value, dueTime: time.value, labelIds, checklist: checklist.value(),
    ...(due.validity?.badInput ? { dueBad: true } : {}), ...(time.validity?.badInput ? { timeBad: true } : {}),
  });
  // Label order doesn't matter, and tidied spaces aren't an edit.
  const print = (f) => JSON.stringify([recOf({ ...f, labelIds: [...f.labelIds].sort() }, null), !!f.dueBad, !!f.timeBad]);
  const isDirty = () => !settled && print(collect()) !== print(base);

  // ---- actions
  async function save() {
    if (saving) return;
    const now = openBoardOf(store, board.id);
    if (!now) { errors.show({ form: 'This board was deleted or archived on another device. Copy anything you need, then close.' }); return; }
    const form = collect();
    const sameColumn = !!task && form.columnId === base.columnId; // moved elsewhere meanwhile: leave it there
    if (sameColumn) form.columnId = columnOf(now, findTask(store, task.id)?.task ?? form).id;
    const r = taskFromForm(form, now);
    if (!r.ok) {
      if (r.errors.columnId) paintStatus(now, null);
      errors.show(r.errors);
      return;
    }
    const patch = task ? changedFields(r.rec, recOf(base, now)) : r.rec;
    if (sameColumn) delete patch.columnId;
    // A checklist line still being typed has no id of its own yet.
    if (patch.checklist) patch.checklist = patch.checklist.map(({ id, ...c }) => (id === 'typed' ? c : { id, ...c }));
    saving = true;
    let rec;
    try {
      rec = !task ? await store.addTask({ ...patch, boardId: board.id }) : Object.keys(patch).length ? await store.updateTask(task.id, patch) : null;
    } catch (e) {
      saving = false;
      errors.show({ form: e?.message === 'NotFound' ? 'This task was deleted on another device. Copy anything you need, then close.' : 'Couldn’t save the task. Try again.' });
      return;
    }
    finish();
    if (!rec) return;
    toast(`${task ? 'Saved' : 'Added'} ${short(rec.title)}${hiddenByFilters(rec) ? '. The filters are hiding it.' : ''}`);
  }
  function hiddenByFilters(rec) {
    if (parseTodosRoute(location.hash).boardId !== board.id) return false;
    const settledTask = store.listTasks(board.id).find((t) => t.id === rec.id);
    return !!settledTask && !applyFilters([settledTask], boardSession(board.id).filters, ctx.today).length;
  }
  const finish = () => { settled = true; drafts.delete(key); close(); };
  async function duplicate() {
    if (isDirty()) { errors.show({ form: 'Save your changes first, then duplicate it.' }); return; }
    if (saving) return;
    saving = true;
    const now = findTask(store, task.id)?.task;
    let copy;
    try {
      const { title: name, notes: text, columnId, priority: p, due: d, dueTime, labelIds: l, checklist: items } = now;
      copy = await store.addTask({ boardId: board.id, title: copyTitle(name), notes: text, columnId, priority: p, due: d, dueTime, labelIds: l, checklist: items.map(({ text: t, done }) => ({ text: t, done })) });
    } catch { saving = false; errors.show({ form: 'Couldn’t duplicate it. It may have been deleted on another device.' }); return; }
    finish();
    toast(`Added ${short(copy.title)} at the end of ${columnOf(board, copy).name}`, { action: { label: 'Undo', onClick: () => store.deleteTask(copy.id).catch(() => toast('Couldn’t undo that.')) } });
  }
  async function remove() {
    if (saving) return;
    saving = true;
    nextFocus = neighbourOf(task.id);
    if (!await deleteTaskWithUndo(store, task)) { saving = false; nextFocus = null; return; }
    const unsaved = isDirty() ? { base, form: collect() } : null;
    finish();
    if (unsaved) drafts.set(key, unsaved); // there again if the delete is undone
  }

  // ---- layout
  const field = (id, name, control, error, extra = null) => h('div', { class: 'field' }, h('label', { class: 'field-label', for: id }, name, extra && h('span', { class: 'optional' }, extra)), control, errors.box(error));
  const group = (id, name, control, error) => h('div', { class: 'field', role: 'group', 'aria-labelledby': id }, h('p', { id, class: 'field-label' }, name), control, error && errors.box(error));
  const here = parseTodosRoute(location.hash).boardId === board.id;
  const space = store.state.spaces.find((s) => s.id === board.spaceId);
  const form = h('form', { class: 'entry-form todo-form task-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    !here && h('p', { class: 'field-help' }, 'On ', h('a', { href: todosHref(board.id) }, `${space?.name ?? ''} / ${board.name}`)),
    draft && h('p', { class: 'field-help', role: 'status' }, 'You picked up where you left off. These changes aren’t saved yet.'),
    board.isDemo && h('p', { class: 'field-help' }, 'This is a demo board. Its tasks aren’t synced, and they go when you clear demo data.'),
    field(ids.title, 'Title', title, 'title'),
    h('div', { class: 'when-row' }, field(ids.due, 'Date ', due, 'due', '(optional)'), timeField),
    errors.box('dueTime'),
    field(ids.status, 'Status', status, 'columnId'),
    group(ids.prio, 'Priority', chips({ labelledby: ids.prio, value: priority, options: PRIORITIES.map((p) => ({ value: p, label: PRIORITY_SHORT[p], icon: p === 'none' ? null : priorityMark(p, '') })), onChange: (v) => { priority = v; } }), 'priority'),
    group(ids.labels, 'Labels', labelBox),
    group(ids.check, 'Checklist', checklist.el, 'checklist'),
    field(ids.notes, 'Notes ', notes, 'notes', '(optional)'),
    h('div', { class: ['form-foot', task && 'has-delete'] }, errors.box('form'), h('div', { class: 'foot-actions' },
      task && h('button', { type: 'button', class: 'btn btn-danger-quiet delete-btn', onClick: remove }, 'Delete'),
      task && h('button', { type: 'button', class: 'btn delete-btn', onClick: duplicate }, 'Duplicate'),
      h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, task ? 'Save changes' : 'Add task'))));

  function onClose() {
    if (isDirty()) { // the page changed under it
      drafts.set(key, { base, form: collect() });
      toast(`${title.value.trim() ? `“${short(title.value.trim())}”` : 'Your new task'} has unsaved changes`, { action: { label: 'Keep editing', onClick: () => openTaskSheet(ctx, { taskId, boardId }) } });
    }
    if (nextFocus) refocusId(nextFocus); else refocusOpener(opener)();
  }
  close = openSheet(form, { title: task ? 'Task' : 'New task', onClose, guard: discardGuard(isDirty, () => { settled = true; drafts.delete(key); }) });
}
