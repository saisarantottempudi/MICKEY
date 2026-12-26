// Filters, search and sorting for a board's views. Pure, apart from the per-board session kept at the
// end: it lives in memory only (gone on reload, never in the store, a backup or sync).
// Tasks must be settled ones (store.listTasks).
import { PRIORITIES, compareOrder, isOverdue } from '../todos.js';
import { addDays } from '../format.js';
import { UPCOMING_DAYS } from './todos-vm.js';
import { PRIORITY_NAMES } from './todos-text.js';

/** labelIds and priority: any of the chosen ones; due: one of DUE_FILTERS or null. Kinds combine with AND. */
export const NO_FILTERS = Object.freeze({ labelIds: Object.freeze([]), priority: Object.freeze([]), due: null, query: '' });
export const DUE_FILTERS = Object.freeze({ overdue: 'Overdue', today: 'Due today', week: `Due in the next ${UPCOMING_DAYS} days`, none: 'No date' });

const words = (q) => String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
export const isFiltering = (f) => !!(f?.labelIds?.length || f?.priority?.length || f?.due || words(f?.query).length);

const DUE = {
  overdue: (t, today) => isOverdue(t, today),
  today: (t, today) => t.due === today,
  week: (t, today) => !!t.due && t.due >= today && t.due <= addDays(today, UPCOMING_DAYS),
  none: (t) => !t.due,
};

/** The tasks that pass every filter, in the order given. Search: every word, in the title or checklist. */
export function applyFilters(tasks, { labelIds = [], priority = [], due = null, query = '' } = {}, todayIso) {
  const need = words(query);
  return tasks.filter((t) => {
    if (labelIds.length && !labelIds.some((id) => t.labelIds.includes(id))) return false;
    if (priority.length && !priority.includes(t.priority)) return false;
    if (due && !DUE[due](t, todayIso)) return false;
    if (!need.length) return true;
    const text = [t.title, ...t.checklist.map((c) => c.text)].join('\n').toLowerCase();
    return need.every((w) => text.includes(w));
  });
}

/** Filters without labels the board no longer has. */
export const knownFilters = (f, labels) => ({ ...NO_FILTERS, ...f, labelIds: (f.labelIds ?? []).filter((id) => labels.some((l) => l.id === id)) });

/** What is on, one entry per removable chip: {key, text, tone?, without: the filters once it is removed}. */
export function activeFilters(filters, labels) {
  const f = knownFilters(filters, labels);
  return [
    ...f.labelIds.map((id) => { const l = labels.find((x) => x.id === id); return { key: `l-${id}`, text: l.name, tone: l.color, without: { ...f, labelIds: f.labelIds.filter((x) => x !== id) } }; }),
    ...f.priority.map((p) => ({ key: `p-${p}`, text: PRIORITY_NAMES[p], without: { ...f, priority: f.priority.filter((x) => x !== p) } })),
    ...(f.due ? [{ key: 'due', text: DUE_FILTERS[f.due], without: { ...f, due: null } }] : []),
    ...(words(f.query).length ? [{ key: 'q', text: `“${f.query.trim()}”`, without: { ...f, query: '' } }] : []),
  ];
}

// ---------------------------------------------------------------- sorting (table)
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Sort keys, with the direction a first press gives. */
export const SORTS = Object.freeze({ title: 'asc', column: 'asc', priority: 'desc', due: 'asc' });

/** Sorted copy. Equal tasks keep board order; tasks without a date come last in both directions. */
export function sortTasks(tasks, { key, dir }, columns) {
  const at = new Map(columns.map((c, i) => [c.id, i]));
  const byBoard = (a, b) => at.get(a.columnId) - at.get(b.columnId) || compareOrder(a, b);
  const by = {
    title: (a, b) => a.title.localeCompare(b.title),
    column: (a, b) => at.get(a.columnId) - at.get(b.columnId),
    priority: (a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority),
    due: (a, b) => cmp(a.due, b.due) || cmp(a.dueTime ?? '~', b.dueTime ?? '~'),
  }[key];
  const sign = dir === 'desc' ? -1 : 1;
  return [...tasks].sort((a, b) => {
    if (key === 'due' && !a.due !== !b.due) return a.due ? -1 : 1;
    return (key === 'due' && !a.due ? 0 : sign * by(a, b)) || byBoard(a, b);
  });
}

// ---------------------------------------------------------------- session
const sessions = new Map();
/** Per board: {filters, text (as typed), sort, scrollLeft}, and from the calendar calDate and calAll. */
export function boardSession(boardId) {
  if (!sessions.has(boardId)) sessions.set(boardId, { filters: NO_FILTERS, text: '', sort: { key: 'column', dir: 'asc' }, scrollLeft: 0 });
  return sessions.get(boardId);
}
