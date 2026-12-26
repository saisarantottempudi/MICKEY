// To-dos mutators for js/store.js: spaces > boards > tasks. Same patterns as the rest of the store
// (tombstones, every non-demo write queued for sync, Undo via restore*), and every multi-record change
// is ONE transaction and one notification (commit).
//
// Cascades: deleting a space (board) tombstones its live boards and tasks too, each marked
//   deletedWith: <id of the record the user deleted>. Restoring revives exactly the marked children, so
//   something deleted on its own earlier stays deleted. The marker goes on restore, so it works once.
//   A remote edit may revive the parent before Undo: restore then still brings the children back.
// Demo: a board or task created inside a demo space or board is a demo record too (never synced, removed
//   by clearDemo), because its parent never reaches the other devices.
// Only the fields listed below can be set by callers; the store owns ids, timestamps, doneAt, isDemo.
import {
  DEFAULT_COLUMNS, SPACE_ICONS, TODO_COLORS, LIMITS, compareOrder, orderBetween, columnOf, groupByColumn,
  reachable, settleTask, validateSpace, validateBoard, validateTask,
} from './todos.js';

const err = (m) => new Error(m);
const norm = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ') : s);
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(o ?? {}, k)).map((k) => [k, o[k]]));
const SPACE_FIELDS = ['name', 'icon', 'color', 'order', 'archived'];
const BOARD_FIELDS = ['spaceId', 'name', 'columns', 'labels', 'order', 'archived'];
const TASK_FIELDS = ['columnId', 'title', 'notes', 'priority', 'due', 'dueTime', 'labelIds', 'checklist'];
// Past this length a key means a gap split hundreds of times: renumber the column instead.
const ORDER_SOFT_MAX = LIMITS.order / 2;

const isObj = (x) => x !== null && typeof x === 'object';
const withId = (x) => (isObj(x) && x.id == null ? { ...x, id: crypto.randomUUID() } : x);
/** New columns / labels / checklist items may come without an id (and without done: not done). */
const items = (list, { done = false, name = 'name' } = {}) => (Array.isArray(list)
  ? list.map((x) => (isObj(x) ? withId({ ...x, [name]: norm(x[name]), ...(done ? { done: x.done ?? false } : {}) }) : x)) : list);

const cleanSpace = (r) => ({ ...r, name: norm(r.name) });
const cleanBoard = (r) => ({ ...r, name: norm(r.name), columns: items(r.columns, { done: true }), labels: items(r.labels) });
function cleanTask(r) {
  const { due, dueTime, ...rest } = r;
  return {
    ...rest, title: norm(r.title), checklist: items(r.checklist, { done: true, name: 'text' }),
    ...(due ? { due, ...(dueTime ? { dueTime } : {}) } : {}), // no date, no time
  };
}
const lastOrder = (list) => orderBetween([...list].sort(compareOrder).at(-1)?.order ?? null, null);

/** Live to-dos whose parents are live, consistent with their boards: what a backup file holds. */
export function exportTodos(live) {
  const spaces = live('spaces');
  const { boards, tasks } = reachable({ spaces, boards: live('boards'), tasks: live('tasks') });
  const byId = new Map(boards.map((b) => [b.id, b]));
  return { spaces, boards, tasks: tasks.map((t) => settleTask(byId.get(t.boardId), t)) };
}

/** ctx: the store internals {locked, create, commit, liveGet, live, all, stamp}. */
export function todoMutators({ locked, create, commit, liveGet, live, all, stamp }) {
  const need = (store, id) => { const r = liveGet(store, id); if (!r) throw err('NotFound'); return r; };
  const boardsIn = (spaceId) => live('boards').filter((b) => b.spaceId === spaceId);
  const tasksIn = (boardId) => live('tasks').filter((t) => t.boardId === boardId);
  const next = (store, cur, rec) => ({ store, rec: { ...rec, updatedAt: stamp(cur) }, base: cur });
  const demoOf = (parent) => (parent.isDemo ? { isDemo: true } : {});
  const sameDemo = (a, b) => !!a.isDemo === !!b.isDemo;

  // prevName: the stored name when editing. A clash is refused only when the name changes: two devices
  // can create the same name and both must stay editable (as for habits).
  function checkSpace(rec, prevName = null) {
    if (validateSpace(rec).length) throw err('InvalidSpace');
    const lower = rec.name.toLowerCase();
    if (prevName !== null && norm(prevName).toLowerCase() === lower) return;
    if (live('spaces').some((s) => s.id !== rec.id && norm(s.name).toLowerCase() === lower)) throw err('DuplicateSpace');
  }
  const checkBoard = (rec) => { if (validateBoard(rec).length) throw err('InvalidBoard'); };
  const checkTask = (rec, board) => { if (validateTask(rec, board).length) throw err('InvalidTask'); };
  const needColumn = (board, id) => { if (!board.columns.some((c) => c.id === id)) throw err('InvalidColumn'); };

  /**
   * Task changes needed when a board goes from cur to rec: tasks of a removed column go to the end of the
   * first column (keeping their sequence), and doneAt follows a changed done flag. Others are untouched.
   */
  function followBoard(cur, rec) {
    const groups = groupByColumn(cur, live('tasks'));
    const kept = new Map(rec.columns.map((c) => [c.id, c]));
    const first = rec.columns[0];
    let end = groups.get(first.id)?.at(-1)?.order ?? null;
    const changes = [];
    for (const col of cur.columns) {
      const now = kept.get(col.id);
      if (now && now.done === col.done) continue;
      for (const t of groups.get(col.id)) {
        const moved = now ? { ...t, columnId: col.id } : { ...t, columnId: first.id, order: (end = orderBetween(end, null)) };
        const c = next('tasks', t, moved);
        c.rec = settleTask(rec, c.rec);
        changes.push(c);
      }
    }
    return changes;
  }

  /** Commit a new version of a board together with what it means for its tasks. */
  async function writeBoard(cur, fields) {
    const change = next('boards', cur, cleanBoard({ ...cur, ...fields }));
    checkBoard(change.rec);
    const tasks = followBoard(cur, change.rec);
    await commit([change, ...tasks]);
    return { rec: change.rec, tasks };
  }

  /** Tombstone root and its live children in one transaction. */
  async function removeTree(store, id, children) {
    const root = need(store, id);
    const dead = (s, cur, extra) => { const t = stamp(cur); return { store: s, rec: { ...cur, ...extra, deletedAt: t, updatedAt: t }, base: cur }; };
    await commit([dead(store, root), ...children.map(([s, r]) => dead(s, r, { deletedWith: id }))]);
  }

  const revive = (store, cur) => {
    const { deletedAt, deletedWith, ...rest } = cur;
    return next(store, cur, rest);
  };
  const marked = (store, ids) => [...all[store].values()].filter((r) => r.deletedAt && r.deletedWith && ids.has(r.deletedWith));
  const reviveTask = (cur, board) => {
    const c = revive('tasks', cur);
    c.rec = settleTask(board, c.rec);
    return c;
  };

  /** Place a task in a sorted column (without it): {order, changes} (changes: others, if renumbered). */
  function place(list, at) {
    const prev = list[at - 1]?.order ?? null;
    const foll = list[at]?.order ?? null;
    if (prev === null || foll === null || prev < foll) {
      const order = orderBetween(prev, foll);
      if (order.length <= ORDER_SOFT_MAX) return { order, changes: [] };
    }
    // Equal orders (two devices) or a worn-out gap: give the whole column fresh keys.
    let key = null;
    let order = null;
    const changes = [];
    for (let i = 0; i <= list.length; i++) {
      if (i === at) order = key = orderBetween(key, null);
      if (i === list.length) break;
      key = orderBetween(key, null);
      if (list[i].order !== key) changes.push(next('tasks', list[i], { ...list[i], order: key }));
    }
    return { order, changes };
  }

  return {
    // -------------------------------------------------------------- reads (live, sorted, archived included)
    listSpaces: () => live('spaces').sort(compareOrder),
    listBoards: (spaceId) => (liveGet('spaces', spaceId) ? boardsIn(spaceId).sort(compareOrder) : []),
    /** All live tasks of a live board by order then id, settled (column, labels and doneAt agree with the board). */
    listTasks: (boardId) => {
      const board = liveGet('boards', boardId);
      return board ? tasksIn(boardId).sort(compareOrder).map((t) => settleTask(board, t)) : [];
    },

    // -------------------------------------------------------------- spaces
    /** Throws InvalidSpace or DuplicateSpace (name in use by another live space, any case). */
    addSpace: locked((f) => create('spaces', cleanSpace({ icon: SPACE_ICONS[0], color: TODO_COLORS[0], order: lastOrder(live('spaces')), ...pick(f, SPACE_FIELDS) }),
      (rec) => { rec.createdAt = rec.updatedAt; checkSpace(rec); })),
    updateSpace: locked(async (id, p) => {
      const cur = need('spaces', id);
      const c = next('spaces', cur, cleanSpace({ ...cur, ...pick(p, SPACE_FIELDS) }));
      checkSpace(c.rec, cur.name);
      await commit([c]);
      return c.rec;
    }),
    deleteSpace: locked((id) => {
      const boards = boardsIn(id);
      return removeTree('spaces', id, boards.flatMap((b) => [['boards', b], ...tasksIn(b.id).map((t) => ['tasks', t])]));
    }),
    /** Undo deleteSpace with everything it took along. Throws NotFound (nothing to restore) or DuplicateSpace. */
    restoreSpace: locked(async (id) => {
      const cur = all.spaces.get(id);
      if (!cur) throw err('NotFound');
      const changes = [];
      if (cur.deletedAt) {
        const c = revive('spaces', cur);
        checkSpace(c.rec);
        changes.push(c);
      }
      const boards = marked('boards', new Set([id])).map((b) => revive('boards', b));
      const back = new Map(boards.map((c) => [c.rec.id, c.rec]));
      for (const t of marked('tasks', new Set([id]))) {
        const board = back.get(t.boardId) ?? liveGet('boards', t.boardId);
        if (board) changes.push(reviveTask(t, board));
      }
      changes.push(...boards);
      if (!changes.length) throw err('NotFound');
      await commit(changes);
      return liveGet('spaces', id);
    }),

    // -------------------------------------------------------------- boards
    /** f: {spaceId, name, columns?, labels?}. Throws NotFound (space) or InvalidBoard. */
    addBoard: locked(async (f) => {
      const space = need('spaces', f?.spaceId);
      return create('boards', cleanBoard({ columns: DEFAULT_COLUMNS(), labels: [], order: lastOrder(boardsIn(space.id)), ...pick(f, BOARD_FIELDS), ...demoOf(space) }),
        (rec) => { rec.createdAt = rec.updatedAt; checkBoard(rec); });
    }),
    /** Also moves a board to another space (at its end) and keeps tasks right when columns change. */
    updateBoard: locked(async (id, p) => {
      const cur = need('boards', id);
      const fields = pick(p, BOARD_FIELDS);
      if ('spaceId' in fields && fields.spaceId !== cur.spaceId) {
        if (!sameDemo(need('spaces', fields.spaceId), cur)) throw err('InvalidBoard');
        fields.order ??= lastOrder(boardsIn(fields.spaceId));
      }
      return (await writeBoard(cur, fields)).rec;
    }),
    deleteBoard: locked((id) => removeTree('boards', id, tasksIn(id).map((t) => ['tasks', t]))),
    /** Undo deleteBoard with its tasks. Throws NotFound (nothing to restore, or its space is gone). */
    restoreBoard: locked(async (id) => {
      const cur = all.boards.get(id);
      if (!cur || !liveGet('spaces', cur.spaceId)) throw err('NotFound');
      const changes = [];
      let board = cur;
      if (cur.deletedAt) {
        const c = revive('boards', cur);
        checkBoard(c.rec);
        board = c.rec;
        changes.push(c);
      }
      // Its tasks went with it, or with its space (when the space was revived by another device).
      for (const t of marked('tasks', new Set([id, cur.deletedWith ?? id]))) if (t.boardId === id) changes.push(reviveTask(t, board));
      if (!changes.length) throw err('NotFound');
      await commit(changes);
      return liveGet('boards', id);
    }),

    /**
     * Remove a column; its tasks go to the end of the first remaining column. Resolves with an undo
     * value for restoreColumn. Throws NotFound, or InvalidBoard (a board keeps at least 2 columns).
     */
    deleteColumn: locked(async (boardId, columnId) => {
      const cur = need('boards', boardId);
      const index = cur.columns.findIndex((c) => c.id === columnId);
      if (index < 0) throw err('NotFound');
      const { rec, tasks } = await writeBoard(cur, { columns: cur.columns.filter((c) => c.id !== columnId) });
      return {
        boardId, index, column: cur.columns[index], movedTo: rec.columns[0].id,
        tasks: tasks.map((c) => ({ id: c.rec.id, order: c.base.order, doneAt: c.base.doneAt })),
      };
    }),
    /**
     * Undo deleteColumn: the column returns to its place with those of its tasks that are still in
     * the column deleteColumn put them in (one moved to another column since stays there). Throws NotFound (board gone, or column already
     * back) or InvalidBoard (8 columns already).
     */
    restoreColumn: locked(async (undo) => {
      const cur = need('boards', undo?.boardId);
      if (cur.columns.some((c) => c.id === undo.column.id)) throw err('NotFound');
      const change = next('boards', cur, { ...cur, columns: [...cur.columns.slice(0, undo.index), undo.column, ...cur.columns.slice(undo.index)] });
      checkBoard(change.rec);
      const changes = [change];
      for (const u of undo.tasks) {
        const t = liveGet('tasks', u.id);
        if (!t || t.boardId !== cur.id || t.columnId !== undo.movedTo) continue;
        const c = next('tasks', t, { ...t, columnId: undo.column.id, order: u.order, doneAt: u.doneAt });
        c.rec = settleTask(change.rec, c.rec);
        changes.push(c);
      }
      await commit(changes);
      return change.rec;
    }),

    // -------------------------------------------------------------- tasks
    /** f: {boardId, title, columnId? (default: first), ...}; added at the end of its column. */
    addTask: locked(async (f) => {
      const board = need('boards', f?.boardId);
      const fields = { notes: '', priority: 'none', labelIds: [], checklist: [], ...pick(f, TASK_FIELDS) };
      fields.columnId ??= board.columns[0].id;
      needColumn(board, fields.columnId);
      const order = lastOrder(groupByColumn(board, live('tasks')).get(fields.columnId));
      return create('tasks', { ...cleanTask(fields), boardId: board.id, order, ...demoOf(board) }, (rec) => {
        rec.createdAt = rec.updatedAt;
        if (board.columns.find((c) => c.id === rec.columnId).done) rec.doneAt = rec.updatedAt;
        checkTask(rec, board);
      }, { unchanged: [{ store: 'boards', rec: board }] }); // not onto a board another tab just deleted
    }),
    /**
     * Edit fields; a new columnId also moves the task to the end of that column. due: null (or '')
     * clears the date and time. A task never changes board. Throws NotFound, InvalidColumn, InvalidTask.
     */
    updateTask: locked(async (id, p) => {
      const cur = need('tasks', id);
      const board = need('boards', cur.boardId);
      if (p?.boardId !== undefined && p.boardId !== cur.boardId) throw err('InvalidTask');
      const fields = pick(p, TASK_FIELDS);
      const base = settleTask(board, cur); // drop labels / column the board no longer has
      if (fields.columnId === undefined) delete fields.columnId;
      else needColumn(board, fields.columnId);
      if (fields.columnId && fields.columnId !== base.columnId) fields.order = lastOrder(groupByColumn(board, live('tasks')).get(fields.columnId));
      const c = next('tasks', cur, cleanTask({ ...base, ...fields }));
      checkTask(c.rec, board); // before settling: an unknown label in the patch is an error
      c.rec = settleTask(board, c.rec);
      await commit([c]);
      return c.rec;
    }),
    /**
     * Move within or between columns. beforeId: the task that will sit directly ABOVE it; afterId: the
     * one directly BELOW. beforeId wins; a neighbour no longer in that column (moved by a sync) is
     * ignored; with neither, the task goes to the end. afterId without beforeId can only mean the top, so
     * it goes there even if that neighbour has gone. columnId defaults to the current column.
     * Undo passes order instead: the key the task had before, which puts it back in its old place however
     * its neighbours have moved since. Nothing is written if it is already there. Throws NotFound,
     * InvalidColumn, or InvalidTask (unusable order).
     */
    moveTask: locked(async (id, { columnId, beforeId, afterId, order: exact } = {}) => {
      const cur = need('tasks', id);
      const board = need('boards', cur.boardId);
      const target = columnId ?? columnOf(board, cur).id;
      needColumn(board, target);
      if (exact !== undefined) {
        if (cur.columnId === target && cur.order === exact) return settleTask(board, cur);
        const c = next('tasks', cur, { ...cur, columnId: target, order: exact });
        c.rec = settleTask(board, c.rec);
        checkTask(c.rec, board);
        await commit([c]);
        return c.rec;
      }
      const full = groupByColumn(board, live('tasks')).get(target);
      const list = full.filter((t) => t.id !== id);
      const above = list.findIndex((t) => t.id === beforeId);
      const below = list.findIndex((t) => t.id === afterId);
      const top = beforeId == null && afterId != null;
      const at = above >= 0 ? above + 1 : below >= 0 ? below : top ? 0 : list.length;
      if (cur.columnId === target && full.findIndex((t) => t.id === id) === at) return settleTask(board, cur);
      const { order, changes } = place(list, at);
      const c = next('tasks', cur, { ...cur, columnId: target, order });
      c.rec = settleTask(board, c.rec);
      await commit([c, ...changes]);
      return c.rec;
    }),
    deleteTask: locked(async (id) => { await removeTree('tasks', id, []); }),
    /** Undo deleteTask. Throws NotFound (not deleted, or its board is gone). */
    restoreTask: locked(async (id) => {
      const cur = all.tasks.get(id);
      const board = cur && liveGet('boards', cur.boardId);
      if (!cur?.deletedAt || !board) throw err('NotFound');
      const c = reviveTask(cur, board);
      checkTask(c.rec, board);
      await commit([c]);
      return c.rec;
    }),
  };
}
