// To-dos view-model. Pure: no DOM, no clock. The screen (todos.js), its navigation (todos-nav.js), the
// sheets and the launcher tile all read from here.
//
// A task only counts if its board AND its space are live and not archived: state.tasks can hold tasks
// whose parent went away on another device. Whether a task is done comes from its column (js/todos.js),
// never from its raw doneAt.
import { compareOrder, effectiveDoneAt, isOverdue, LIMITS, PRIORITIES, reachable, SPACE_ICONS, TODO_COLORS } from '../todos.js';
import { addDays } from '../format.js';
import { plural } from './todos-text.js';

const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const UPCOMING_DAYS = 7;

/** Suggestions for a first space: they fill in the form, nothing is created until it is saved. */
export const STARTER_SPACES = Object.freeze([
  { name: 'Job search', icon: 'briefcase', color: 'blue', hint: 'Applications, follow-ups, interviews' },
  { name: 'Move', icon: 'plane', color: 'orange', hint: 'Paperwork, packing, bookings' },
  { name: 'Personal', icon: 'heart', color: 'pink', hint: 'Errands and everything else' },
]);

/** Live, unarchived boards by id with their space: the only boards whose tasks are shown. */
function shownBoards(state) {
  const spaces = new Map(live(state?.spaces).filter((s) => !s.archived).map((s) => [s.id, s]));
  return new Map(live(state?.boards).filter((b) => !b.archived && spaces.has(b.spaceId)).map((b) => [b.id, { board: b, space: spaces.get(b.spaceId) }]));
}

// Within a day: timed tasks by time, then the rest by priority, title and id.
const byDue = (a, b) => cmp(a.due, b.due) || cmp(a.dueTime ?? '~', b.dueTime ?? '~')
  || PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) || a.title.localeCompare(b.title) || cmp(a.id, b.id);

function item(task, { board, space }, overdue) {
  return {
    id: task.id, title: task.title, due: task.due, dueTime: task.dueTime ?? null, priority: task.priority, overdue,
    boardId: board.id, boardName: board.name, spaceName: space.name, spaceIcon: space.icon, spaceColor: space.color,
    isDemo: !!(task.isDemo || space.isDemo), doneColumnId: board.columns.find((c) => c.done)?.id ?? null,
  };
}

/** One pass over the tasks: due buckets, totals and per-board open / done counts. */
function survey(state, todayIso) {
  const boards = shownBoards(state);
  const last = addDays(todayIso, UPCOMING_DAYS);
  const out = { overdue: [], today: [], next7: [] };
  const counts = { overdue: 0, today: 0, next7: 0, later: 0, undated: 0, open: 0 };
  const perBoard = new Map([...boards.keys()].map((id) => [id, { open: 0, done: 0 }]));
  for (const t of live(state?.tasks)) {
    const home = boards.get(t.boardId);
    if (!home) continue;
    if (effectiveDoneAt(home.board, t) !== null) { perBoard.get(t.boardId).done += 1; continue; }
    perBoard.get(t.boardId).open += 1;
    counts.open += 1;
    const late = isOverdue(t, todayIso, home.board);
    const bucket = !t.due ? 'undated' : late ? 'overdue' : t.due === todayIso ? 'today' : t.due <= last ? 'next7' : 'later';
    counts[bucket] += 1;
    out[bucket]?.push(item(t, home, late));
  }
  for (const list of Object.values(out)) list.sort(byDue);
  return { boards, today: out, counts, perBoard };
}

/** {overdue, today, next7}: open tasks with a date, sorted. */
export const todayTasks = (state, todayIso) => survey(state, todayIso).today;

/** The launcher tile's line. Counts only: a title never leaves the To-dos screens. */
export function todosDetail(state, todayIso) {
  if (!live(state?.spaces).length) return 'Nothing yet';
  const { boards, counts } = survey(state, todayIso);
  // Archived only: there are boards or spaces, just none in use.
  if (!boards.size) return live(state.spaces).every((s) => s.archived) || reachable({ spaces: live(state.spaces), boards: live(state.boards) }).boards.length ? 'No active boards' : 'No boards yet';
  const parts = [counts.today && `${counts.today} due today`, counts.overdue && `${counts.overdue} overdue`].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Nothing due today';
}

/** Why a board on the route can't be shown: archived (with what to unarchive) or unknown. */
function missingBoard(state, id) {
  const board = live(state?.boards).find((b) => b.id === id);
  const space = board && live(state?.spaces).find((s) => s.id === board.spaceId);
  if (space?.archived) return { reason: 'archived', store: 'spaces', id: space.id, name: space.name };
  if (space && board.archived) return { reason: 'archived', store: 'boards', id: board.id, name: board.name };
  return { reason: 'unknown' };
}

/**
 * route: parseTodosRoute(hash). Returns
 *   spaces   [{id, name, icon, color, isDemo, boards: [{id, name, isDemo, open, done}]}], sorted
 *   current  the route's board {id, name, view, isDemo, open, done, space}, or null
 *   missing  null, or why the route's board can't be shown
 *   today    todayTasks(); counts {overdue, today, next7, later, undated, open}
 *   archived {spaces: [{id, name, icon, color}], boards: [{id, name, spaceName}]} (boards of unarchived spaces)
 *   hasSpaces (unarchived), hasBoards, hasDemo
 */
export function todosViewModel(state, route, todayIso) {
  const { boards, today, counts, perBoard } = survey(state, todayIso);
  const all = live(state?.spaces).sort(compareOrder);
  const boardVm = (b, space) => ({ id: b.id, name: b.name, isDemo: !!(b.isDemo || space.isDemo), ...perBoard.get(b.id) });
  const spaceVm = (s) => ({ id: s.id, name: s.name, icon: s.icon, color: s.color, isDemo: !!s.isDemo });
  const sortedBoards = [...boards.values()].sort((a, b) => compareOrder(a.board, b.board));
  const spaces = all.filter((s) => !s.archived)
    .map((s) => ({ ...spaceVm(s), boards: sortedBoards.filter((x) => x.space.id === s.id).map((x) => boardVm(x.board, s)) }));
  const names = new Map(spaces.map((s) => [s.id, s.name]));
  const found = route?.boardId ? boards.get(route.boardId) : null;
  return {
    spaces,
    current: found ? { ...boardVm(found.board, found.space), view: route.view, space: spaceVm(found.space) } : null,
    missing: route?.boardId && !found ? missingBoard(state, route.boardId) : null,
    today, counts,
    archived: {
      spaces: all.filter((s) => s.archived).map(spaceVm),
      boards: live(state?.boards).filter((b) => b.archived && names.has(b.spaceId)).sort(compareOrder)
        .map((b) => ({ id: b.id, name: b.name, spaceName: names.get(b.spaceId) })),
    },
    hasSpaces: spaces.length > 0,
    hasBoards: boards.size > 0,
    hasDemo: spaces.some((s) => s.isDemo),
  };
}

/** Sorted items -> [{date, items}], one per due date. */
export function groupByDay(items) {
  const out = [];
  for (const i of items) {
    if (out.at(-1)?.date !== i.due) out.push({ date: i.due, items: [] });
    out.at(-1).items.push(i);
  }
  return out;
}

export function dueText({ due, dueTime }, todayIso) {
  const near = { [addDays(todayIso, -1)]: 'Yesterday', [todayIso]: 'Today', [addDays(todayIso, 1)]: 'Tomorrow' }[due];
  const sameYear = due.slice(0, 4) === todayIso.slice(0, 4);
  const day = near ?? new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
    .format(new Date(`${due}T00:00:00Z`));
  return dueTime ? `${day}, ${dueTime}` : day;
}

// ---------------------------------------------------------------- forms
export const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' '); // as the store saves it
const fail = (field, error) => ({ ok: false, field, error });

export function nameProblem(name, max, what) {
  if (!name) return `Give the ${what} a name.`;
  if (name.length > max) return `Keep the name to ${max} characters or fewer.`;
  if (/[\0\p{Surrogate}]/u.test(name)) return 'That name has a character that can’t be saved. Retype it.';
  return null;
}

/** {ok: true, rec} or {ok: false, field, error}. id: the space being edited. */
export function spaceFromForm(form, state, id = null) {
  const name = norm(form?.name);
  const problem = nameProblem(name, LIMITS.spaceName, 'space');
  if (problem) return fail('name', problem);
  const same = (s) => norm(s.name).toLowerCase() === name.toLowerCase();
  const spaces = live(state?.spaces);
  const own = spaces.find((s) => s.id === id);
  const clash = !(own && same(own)) && spaces.find((s) => s.id !== id && same(s));
  if (clash) {
    return fail('name', clash.archived
      ? `You already have an archived space called “${clash.name}”. Unarchive it, or choose another name.`
      : `You already have a space called “${clash.name}”. Choose another name.`);
  }
  if (!SPACE_ICONS.includes(form.icon)) return fail('icon', 'Choose an icon.');
  if (!TODO_COLORS.includes(form.color)) return fail('color', 'Choose a colour.');
  return { ok: true, rec: { name, icon: form.icon, color: form.color } };
}

/** As spaceFromForm. id: the board being edited (demo and real boards can't swap spaces). */
export function boardFromForm(form, state, id = null) {
  const name = norm(form?.name);
  const problem = nameProblem(name, LIMITS.boardName, 'board');
  if (problem) return fail('name', problem);
  const space = live(state?.spaces).find((s) => s.id === form.spaceId);
  if (!space) return fail('spaceId', 'Choose a space.');
  const own = live(state?.boards).find((b) => b.id === id);
  if (own && !!own.isDemo !== !!space.isDemo) return fail('spaceId', 'Demo boards and your own boards can’t share a space.');
  return { ok: true, rec: { name, spaceId: space.id } };
}

// ---------------------------------------------------------------- deleting
/** What store.deleteSpace / deleteBoard takes along: every live child, archived and done ones too. */
export function deleteImpact(state, store, id) {
  const boards = store === 'spaces' ? live(state?.boards).filter((b) => b.spaceId === id) : [];
  const ids = new Set(store === 'spaces' ? boards.map((b) => b.id) : [id]);
  return { boards: boards.length, tasks: live(state?.tasks).filter((t) => ids.has(t.boardId)).length };
}

export function impactText(store, { boards, tasks }) {
  if (store === 'boards') return tasks ? `This also deletes the ${plural(tasks, 'task')} on it.` : 'It has no tasks.';
  if (!boards) return 'It has no boards or tasks.';
  return tasks ? `This also deletes the ${plural(boards, 'board')} and ${plural(tasks, 'task')} in it.` : `This also deletes the ${plural(boards, 'board')} in it. It has no tasks.`;
}
