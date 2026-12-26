// Task, column and label forms: validation, and the words that say what a change will do. Pure.
import { LIMITS, PRIORITIES, columnOf, validateTask } from '../todos.js';
import { isIsoDate } from '../format.js';
import { nameProblem, norm } from './todos-vm.js';
import { plural, short } from './todos-text.js';

const dirty = (s) => /[\0\p{Surrogate}]/u.test(s);

/** The form fields of a task (or of a new one, from defaults). */
export const formOf = (task, board) => ({
  title: task.title ?? '', notes: task.notes ?? '', columnId: (task.columnId ? columnOf(board, task) : board.columns[0]).id, priority: task.priority ?? 'none',
  due: task.due ?? '', dueTime: task.dueTime ?? '', labelIds: [...(task.labelIds ?? [])], checklist: (task.checklist ?? []).map((c) => ({ ...c })),
});

function checklistProblem(list) {
  if (list.length > LIMITS.checklist) return `A checklist holds up to ${LIMITS.checklist} items. Remove ${list.length - LIMITS.checklist} to save.`;
  const at = list.findIndex((c) => !c.text || c.text.length > LIMITS.checklistText || dirty(c.text));
  if (at < 0) return null;
  const { text } = list[at];
  if (!text) return `Checklist item ${at + 1} is empty. Write something, or remove it.`;
  if (text.length > LIMITS.checklistText) return `Checklist item ${at + 1} is over ${LIMITS.checklistText} characters. Shorten it.`;
  return `Checklist item ${at + 1} has a character that can’t be saved. Retype it.`;
}

/** The form as a record, tidied but not checked. board null: keep unknown labels. */
export function recOf(form, board) {
  const known = board && new Set(board.labels.map((l) => l.id));
  return {
    title: norm(form.title), notes: String(form.notes ?? '').replace(/\r\n?/g, '\n'), columnId: form.columnId, priority: form.priority,
    due: form.due || null, dueTime: form.dueTime || null, labelIds: form.labelIds.filter((id) => !known || known.has(id)),
    checklist: form.checklist.map((c) => ({ ...c, text: norm(c.text) })),
  };
}

/**
 * form: formOf()'s fields, plus dueBad / timeBad when the browser's own field holds something half typed
 * (its value is then ''). board: the board as it is now. {ok: true, rec} with due and dueTime null when
 * empty, or {ok: false, errors: {field: message}}, every problem at once, in the order of the form.
 */
export function taskFromForm(form, board) {
  const rec = recOf(form, board);
  const errors = {};
  if (!rec.title) errors.title = 'Give the task a title.';
  else if (rec.title.length > LIMITS.title) errors.title = `Keep the title to ${LIMITS.title} characters or fewer.`;
  else if (dirty(rec.title)) errors.title = 'That title has a character that can’t be saved. Retype it.';
  if (!board.columns.some((c) => c.id === rec.columnId)) errors.columnId = 'That column no longer exists. Choose another one.';
  if (!PRIORITIES.includes(rec.priority)) errors.priority = 'Choose a priority.';
  if (/^(0\d{3}|\d{5,})-/.test(rec.due)) errors.due = 'Check the year: it needs four digits, like 2026.';
  else if (form.dueBad || (rec.due && !isIsoDate(rec.due))) errors.due = 'That isn’t a real date. Fix it, or clear it.';
  if (form.timeBad || (rec.dueTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(rec.dueTime))) errors.dueTime = 'Enter a time like 14:30, or clear it.';
  else if (rec.dueTime && !rec.due && !errors.due) errors.dueTime = 'A time needs a date. Add a date, or clear the time.';
  if (rec.notes.length > LIMITS.notes) errors.notes = `Keep the notes to ${LIMITS.notes} characters or fewer.`;
  else if (dirty(rec.notes)) errors.notes = 'The notes have a character that can’t be saved. Retype them.';
  const list = checklistProblem(rec.checklist);
  if (list) errors.checklist = list;
  if (Object.keys(errors).length) return { ok: false, errors };
  // The store's own check has the last word; reaching this means the two disagree.
  const items = rec.checklist.map((c, i) => ({ id: `n${i}`, ...c }));
  if (validateTask({ ...rec, checklist: items, id: 't', boardId: board.id, order: 'V' }, board).length) return { ok: false, errors: { form: 'Some details can’t be saved. Check the form.' } };
  return { ok: true, rec };
}

/** The fields of rec that differ from base, so an edit made meanwhile on another device is kept. */
export function changedFields(rec, base) {
  const out = Object.fromEntries(Object.keys(rec).filter((k) => JSON.stringify(rec[k]) !== JSON.stringify(base[k])).map((k) => [k, rec[k]]));
  return 'due' in out || 'dueTime' in out ? { ...out, due: rec.due, dueTime: rec.dueTime } : out;
}

const COPY = ' (copy)';
export const copyTitle = (title) => short(title, LIMITS.title - COPY.length) + COPY;

// ---------------------------------------------------------------- columns
const same = (a, b) => norm(a).toLowerCase() === norm(b).toLowerCase();

/** {ok: true, rec: {name, done}} or {ok: false, error}. id: the column being edited. */
export function columnFromForm(form, board, id = null) {
  const name = norm(form?.name);
  const error = nameProblem(name, LIMITS.columnName, 'column');
  if (error) return { ok: false, error };
  if (id === null && board.columns.length >= LIMITS.columnsMax) return { ok: false, error: `A board has up to ${LIMITS.columnsMax} columns. Delete one first.` };
  const own = board.columns.find((c) => c.id === id);
  const twin = !(own && same(own.name, name)) && board.columns.find((c) => c.id !== id && same(c.name, name));
  if (twin) return { ok: false, error: `This board already has a column called “${twin.name}”. Choose another name.` };
  return { ok: true, rec: { name, done: !!form.done } };
}

const theyWillBe = (n, what) => `${n === 1 ? 'it' : 'they'} will be ${what}`;

/** What store.deleteColumn does: names where the n tasks go, and whether that completes or reopens them. */
export function columnDeleteText(board, columnId, n) {
  const col = board.columns.find((c) => c.id === columnId);
  const rest = board.columns.filter((c) => c.id !== columnId);
  const to = rest[0];
  const out = [n ? `Its ${plural(n, 'task')} ${n === 1 ? 'moves' : 'move'} to the end of “${to.name}”.` : 'It has no tasks.'];
  if (n && to.done && !col.done) out.push(`“${to.name}” is a done column, so ${theyWillBe(n, 'marked done')}.`);
  if (n && col.done && !to.done) out.push(`${n === 1 ? 'It' : 'They'} will be open again.`);
  if (col.done && !rest.some((c) => c.done)) out.push('No other column marks tasks as done, so tasks can’t be ticked off until you choose one.');
  return out.join(' ');
}

/** What changing a column's done setting does to the n tasks in it ('' = nothing). */
export function columnDoneText(was, now, n) {
  if (was === now || !n) return '';
  return `The ${plural(n, 'task')} in it will be ${now ? 'marked done' : 'open again'}.`;
}

// ---------------------------------------------------------------- labels
/** rows [{id?, name, color}] -> {ok: true, labels} or {ok: false, index, error}. */
export function labelsFromForm(rows) {
  const labels = rows.map((r) => ({ ...r, name: norm(r.name) }));
  if (labels.length > LIMITS.labels) return { ok: false, index: LIMITS.labels, error: `A board has up to ${LIMITS.labels} labels. Remove one to add another.` };
  for (const [index, l] of labels.entries()) {
    if (!l.name) return { ok: false, index, error: 'Give this label a name, or remove it.' };
    const error = nameProblem(l.name, LIMITS.labelName, 'label');
    if (error) return { ok: false, index, error };
    if (labels.slice(0, index).some((x) => same(x.name, l.name))) return { ok: false, index, error: `Two labels are called “${l.name}”. Change one of them.` };
  }
  return { ok: true, labels };
}
