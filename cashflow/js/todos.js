// To-dos logic. Pure: no DOM, no I/O, no clock.
//
// space {id, name, icon, color, order, archived?}
// board {id, spaceId, name, columns: [{id, name, done}], labels: [{id, name, color}], order, archived?}
// task  {id, boardId, columnId, title, notes, priority, due?, dueTime?, labelIds, checklist: [{id, text, done}],
//        order, doneAt?}
//   due is an ISO date; dueTime is HH:MM floating local time and needs a due date.
//   doneAt (timestamp) is set by the store when a task enters a done column and removed when it leaves.
//   order is a string key compared by character code (orderBetween). Two devices can produce the same
//   key, so always sort with compareOrder (ties break by id).
// After a sync merge a task can name a column or label its board no longer has: columnOf / settleTask
// treat it as being in the first column, without that label, so no task is ever out of sight.
// doneAt can also contradict the column after a merge, so a raw record's doneAt is never the answer to
// "is it done": use isDone / effectiveDoneAt, or tasks from store.listTasks (already settled).
import { isIsoDate } from './format.js';
import { hasBadKeys, isBadKey } from './models.js';

export const PRIORITIES = Object.freeze(['none', 'low', 'medium', 'high']);
/** Fixed glyph ids (drawn by the UI) and color token ids; the first of each is the default. */
export const SPACE_ICONS = Object.freeze(['folder', 'briefcase', 'home', 'plane', 'heart', 'book', 'star', 'cart', 'code', 'leaf', 'people', 'tools']);
export const TODO_COLORS = Object.freeze(['green', 'blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'grey']);
export const LIMITS = Object.freeze({
  spaceName: 40, boardName: 60, columnsMin: 2, columnsMax: 8, columnName: 30, labels: 12, labelName: 24,
  title: 200, notes: 2000, checklist: 30, checklistText: 120, order: 200,
});

/** A fresh copy of the starting columns (ids only need to be unique within a board). */
export const DEFAULT_COLUMNS = () => [
  { id: 'todo', name: 'To do', done: false },
  { id: 'doing', name: 'Doing', done: false },
  { id: 'done', name: 'Done', done: true },
];

// ---------------------------------------------------------------- order keys
// Base-62 digits in character-code order. A key is a fraction 0.d1d2d3...; it never ends in '0', so
// there is always room before it.
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
const ORDER_RE = /^[0-9A-Za-z]*[1-9A-Za-z]$/;
const isOrder = (v) => typeof v === 'string' && ORDER_RE.test(v);
const digit = (s, i) => (i < s.length ? DIGITS.indexOf(s[i]) : 0);

// Open ends step by one digit instead of halving, so long runs of appends or prepends stay short.
function after(a) {
  let i = 0;
  while (digit(a, i) === BASE - 1) i++;
  return a.slice(0, i) + DIGITS[digit(a, i) + 1];
}
function before(b) {
  let i = 0;
  while (digit(b, i) === 0) i++;
  const d = digit(b, i);
  return b.slice(0, i) + (d > 1 ? DIGITS[d - 1] : `0${DIGITS[BASE - 1]}`);
}
function middle(a, b) {
  let out = '';
  let hi = b; // null once the key is already below b: the rest is only bounded by a
  for (let i = 0; ; i++) {
    const lo = digit(a, i);
    const top = hi === null ? BASE : digit(hi, i);
    if (top - lo > 1) return out + DIGITS[Math.floor((lo + top) / 2)];
    out += DIGITS[lo];
    if (top > lo) hi = null;
  }
}

/**
 * A key strictly between a and b (null = open end). Deterministic. Throws InvalidOrder when a or b is
 * not a key or a >= b: the caller then has to renumber (see moveTask in js/store-todos.js).
 */
export function orderBetween(a, b) {
  if ((a !== null && !isOrder(a)) || (b !== null && !isOrder(b)) || (a !== null && b !== null && a >= b)) throw new Error('InvalidOrder');
  if (a === null && b === null) return DIGITS[BASE / 2];
  if (b === null) return after(a);
  return a === null ? before(b) : middle(a, b);
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Sort by order, then id. Never use a locale compare on order keys. */
export const compareOrder = (a, b) => cmp(a.order, b.order) || cmp(a.id, b.id);

// ---------------------------------------------------------------- validators ([] = fine)
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v) && !isBadKey(v);
// NUL and lone surrogates can't be stored by the sync database (jsonb), so they are refused here.
const isCleanText = (v) => typeof v === 'string' && !/[\0\p{Surrogate}]/u.test(v);
/** True if any text or field name in v (at any depth; call hasBadKeys first, it limits the depth) can't be stored. */
const hasDirtyText = (v) => (typeof v === 'string' ? !isCleanText(v)
  : v !== null && typeof v === 'object' && Object.entries(v).some(([k, x]) => !isCleanText(k) || hasDirtyText(x)));
const isName = (v, max) => isCleanText(v) && v.trim() !== '' && v.length <= max;
const isStamp = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v) && !Number.isNaN(Date.parse(v));
const isTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const unique = (xs) => new Set(xs).size === xs.length;

/** Problems shared by all three records, or null when rec is unusable (not a record, dangerous keys). */
function commonProblems(rec) {
  if (!isRecord(rec)) return ['not a record'];
  if (!isId(rec.id)) return ['missing or unusable id'];
  if (hasBadKeys(rec)) return ['unexpected field'];
  if (hasDirtyText(rec)) return ['text has an unreadable character'];
  const out = [];
  if (rec.deletedWith != null && !isId(rec.deletedWith)) out.push('delete marker is unreadable');
  if (!isOrder(rec.order) || rec.order.length > LIMITS.order) out.push('order is unreadable');
  if (rec.archived != null && typeof rec.archived !== 'boolean') out.push('archived must be true or false');
  if (rec.createdAt != null && !isStamp(rec.createdAt)) out.push('creation time is unreadable');
  return out;
}

export function validateSpace(rec) {
  const out = commonProblems(rec);
  if (!isRecord(rec)) return out;
  if (!isName(rec.name, LIMITS.spaceName)) out.push(`name must be 1 to ${LIMITS.spaceName} characters`);
  if (!SPACE_ICONS.includes(rec.icon)) out.push('unknown icon');
  if (!TODO_COLORS.includes(rec.color)) out.push('unknown color');
  return out;
}

export function validateBoard(rec) {
  const out = commonProblems(rec);
  if (!isRecord(rec)) return out;
  if (!isId(rec.spaceId)) out.push('space is missing');
  if (!isName(rec.name, LIMITS.boardName)) out.push(`name must be 1 to ${LIMITS.boardName} characters`);
  const { columns, labels } = rec;
  if (!Array.isArray(columns) || columns.length < LIMITS.columnsMin || columns.length > LIMITS.columnsMax) out.push(`needs ${LIMITS.columnsMin} to ${LIMITS.columnsMax} columns`);
  else if (!columns.every((c) => isRecord(c) && isId(c.id) && isName(c.name, LIMITS.columnName) && typeof c.done === 'boolean')) out.push(`every column needs a name of 1 to ${LIMITS.columnName} characters and a done setting`);
  else if (!unique(columns.map((c) => c.id))) out.push('two columns share an id');
  if (!Array.isArray(labels) || labels.length > LIMITS.labels) out.push(`labels must be a list of up to ${LIMITS.labels}`);
  else if (!labels.every((l) => isRecord(l) && isId(l.id) && isName(l.name, LIMITS.labelName) && TODO_COLORS.includes(l.color))) out.push(`every label needs a name of 1 to ${LIMITS.labelName} characters and a known color`);
  else if (!unique(labels.map((l) => l.id))) out.push('two labels share an id');
  return out;
}

const idsOf = (list) => (Array.isArray(list) ? list.filter(isRecord).map((x) => x.id) : []);

/** board (optional): also check that the task's board, column and labels are the board's own. */
export function validateTask(rec, board) {
  const out = commonProblems(rec);
  if (!isRecord(rec)) return out;
  if (!isId(rec.boardId)) out.push('board is missing');
  if (!isId(rec.columnId)) out.push('column is missing');
  if (!isName(rec.title, LIMITS.title)) out.push(`title must be 1 to ${LIMITS.title} characters`);
  if (!isCleanText(rec.notes) || rec.notes.length > LIMITS.notes) out.push(`notes must be text of up to ${LIMITS.notes} characters`);
  if (!PRIORITIES.includes(rec.priority)) out.push('priority must be none, low, medium or high');
  if (rec.due != null && !isIsoDate(rec.due)) out.push('due date must be a real date (YYYY-MM-DD)');
  if (rec.dueTime != null && !isTime(rec.dueTime)) out.push('due time must be HH:MM');
  else if (rec.dueTime != null && rec.due == null) out.push('a due time needs a due date');
  if (rec.doneAt != null && !isStamp(rec.doneAt)) out.push('completion time is unreadable');
  const { labelIds, checklist } = rec;
  const labelsOk = Array.isArray(labelIds) && labelIds.length <= LIMITS.labels && labelIds.every(isId) && unique(labelIds);
  if (!labelsOk) out.push('labels must be a list of label ids');
  if (!Array.isArray(checklist) || checklist.length > LIMITS.checklist) out.push(`checklist must be a list of up to ${LIMITS.checklist} items`);
  else if (!checklist.every((c) => isRecord(c) && isId(c.id) && isName(c.text, LIMITS.checklistText) && typeof c.done === 'boolean')) out.push(`every checklist item needs text of 1 to ${LIMITS.checklistText} characters`);
  else if (!unique(checklist.map((c) => c.id))) out.push('two checklist items share an id');
  if (board !== undefined) {
    if (rec.boardId !== board?.id) out.push('board does not match');
    if (!idsOf(board?.columns).includes(rec.columnId)) out.push('column is not on its board');
    const known = idsOf(board?.labels);
    if (labelsOk && !labelIds.every((id) => known.includes(id))) out.push('label is not on its board');
  }
  return out;
}

// ---------------------------------------------------------------- helpers for the store and the views
/** The column a task is shown in: its own, or the first one if the board no longer has it. */
export const columnOf = (board, task) => board.columns.find((c) => c.id === task.columnId) ?? board.columns[0];

export const isDone = (board, task) => columnOf(board, task).done;

/**
 * When the task was completed (timestamp), or null if it is not done. The one value views, exports and
 * the calendar feed may use: the column decides, doneAt only says when (else the last change does).
 */
export const effectiveDoneAt = (board, task) => (isDone(board, task) ? task.doneAt ?? task.updatedAt : null);

/**
 * Not done and due before today. Due today is never overdue, whatever its time. Pass the board for a raw
 * record (state.tasks); without it the task must be a settled one (store.listTasks).
 */
export const isOverdue = (task, todayIso, board) => !!task.due && task.due < todayIso && !(board ? isDone(board, task) : task.doneAt);

/** The task made consistent with its board: a real column, known labels, doneAt matching the column. */
export function settleTask(board, task) {
  const known = new Set(board.labels.map((l) => l.id));
  const { doneAt: _raw, ...rest } = task;
  const doneAt = effectiveDoneAt(board, task);
  return { ...rest, columnId: columnOf(board, task).id, labelIds: task.labelIds.filter((id) => known.has(id)), ...(doneAt === null ? {} : { doneAt }) };
}

/** Map of every column id (in board order) -> its live tasks, sorted by order then id. Tasks are returned as given. */
export function groupByColumn(board, tasks) {
  const out = new Map(board.columns.map((c) => [c.id, []]));
  for (const t of tasks) if (t.boardId === board.id && !t.deletedAt) out.get(columnOf(board, t).id).push(t);
  for (const list of out.values()) list.sort(compareOrder);
  return out;
}

/**
 * Of these live records, the boards whose space is among them and the tasks on such boards (archived ones
 * too): what the screens can reach and a backup holds.
 */
export function reachable({ spaces, boards, tasks }) {
  const spaceIds = new Set((spaces ?? []).map((s) => s.id));
  const shown = (boards ?? []).filter((b) => spaceIds.has(b.spaceId));
  const ids = new Set(shown.map((b) => b.id));
  return { boards: shown, tasks: (tasks ?? []).filter((t) => ids.has(t.boardId)) };
}

/**
 * Live boards and tasks nobody can see because their board or space is not live here: it has not arrived
 * yet, or was deleted on another device while they were being edited. They are kept, never dropped.
 */
export function countOrphans(state) {
  const seen = reachable(state);
  const real = (list) => (list ?? []).filter((r) => !r.isDemo).length;
  return real(state.boards) - real(seen.boards) + real(state.tasks) - real(seen.tasks);
}
