// Task writes that come with words: move (announced or toasted), quick priority, delete. The task sheet,
// the cards and the table all go through here.
import { h, icon, openSheet, toast, announce } from './dom.js';
import { refocusId } from './todos-actions.js';
import { refocusOpener } from './entry-sheet-parts.js';
import { movedText } from './dnd.js';
import { short, PRIORITY_SHORT } from './todos-text.js';
import { PRIORITIES, columnOf } from '../todos.js';

/** The board if it and its space are live and in use: the only boards tasks are opened on. */
export function openBoardOf(store, boardId) {
  const board = store.state.boards.find((b) => b.id === boardId && !b.deletedAt && !b.archived);
  return board && store.state.spaces.some((s) => s.id === board.spaceId && !s.deletedAt && !s.archived) ? board : null;
}
/** {task (settled), board} or null. */
export function findTask(store, id) {
  const raw = store.state.tasks.find((t) => t.id === id && !t.deletedAt);
  const board = raw && openBoardOf(store, raw.boardId);
  return board ? { board, task: store.listTasks(board.id).find((t) => t.id === id) } : null;
}
const GONE = 'That task is no longer here.';

/**
 * Move a task and say where it ended up, read back from the store: a sync may have moved or removed its
 * new neighbours in the meantime (the store then uses the one that is left, else the top for a drop there, or the end of the column).
 * to: as store.moveTask. shown(task): which tasks are on screen, when filters hide some; positions then
 * count those. title: its name as last seen. withToast: a toast with Undo instead of an announcement (for the menu).
 */
export async function moveTaskTo(store, id, to, { shown = null, withToast = false, title = null } = {}) {
  const was = findTask(store, id);
  let rec;
  try { rec = await store.moveTask(id, to); } catch (e) {
    const now = findTask(store, id);
    if (!now) toast(`“${short(was?.task.title ?? title ?? 'That task')}” was deleted, so it couldn’t be moved.`);
    else if (e?.message === 'InvalidColumn') toast(`That column was deleted. “${short(now.task.title)}” is still in ${columnOf(now.board, now.task).name}.`);
    else toast('Couldn’t move that. Try again.');
    return;
  }
  const { board } = findTask(store, id) ?? {};
  if (!board) return;
  const list = store.listTasks(board.id).filter((t) => t.columnId === rec.columnId && (t.id === id || !shown || shown(t)));
  const text = movedText(rec.title, columnOf(board, rec).name, list.findIndex((t) => t.id === id) + 1, list.length) + (shown ? ' shown' : '');
  // Bring it into view: it may be in a column off the side of a phone screen.
  setTimeout(() => document.getElementById(`task-${id}`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }), 0);
  if (!withToast) { announce(text); return; }
  toast(text, { action: { label: 'Undo', onClick: () => store.moveTask(id, { columnId: was.task.columnId, order: was.task.order }).then(() => refocusId(`move-${id}`, `status-${id}`)).catch(() => toast('Couldn’t undo that.')) } });
}

/** The way to move without dragging: every column, and places within this one unless reorder is false. */
export function openMoveSheet(store, id, { shown = null, reorder = true } = {}) {
  const found = findTask(store, id);
  if (!found) { toast(GONE); return; }
  const { board, task } = found;
  const opener = document.activeElement;
  let close = () => {};
  const go = (to) => () => { close(); moveTaskTo(store, id, to, { shown, withToast: true }); };
  const list = store.listTasks(board.id).filter((t) => t.columnId === task.columnId && (t.id === id || !shown || shown(t)));
  const i = list.findIndex((t) => t.id === id);
  const place = (name, glyph, to, off) => h('button', { type: 'button', class: 'btn', disabled: off, onClick: go(to) }, icon(glyph, { size: 18 }), name);
  close = openSheet(h('div', { class: 'move-sheet' },
    h('p', { class: 'todo-wrap' }, h('strong', null, task.title)),
    h('ul', { class: 'pick-list', 'aria-label': 'Columns' }, board.columns.map((c) => h('li', null, c.id === task.columnId
      ? h('p', { class: 'pick is-current', 'aria-current': 'true' }, h('span', { class: 'todo-wrap' }, c.name), h('span', { class: 'muted' }, 'It’s here now'))
      : h('button', { type: 'button', class: 'pick', onClick: go({ columnId: c.id }) }, h('span', { class: 'todo-wrap' }, c.name))))),
    reorder && list.length > 1 && h('div', { class: 'move-places', role: 'group', 'aria-label': `Place in ${columnOf(board, task).name}` },
      place('To the top', 'up', { afterId: list[0].id }, i === 0),
      place('Up one', 'up', { beforeId: list[i - 2]?.id, afterId: list[i - 1]?.id }, i === 0),
      place('Down one', 'down', { beforeId: list[i + 1]?.id }, i === list.length - 1),
      place('To the bottom', 'down', { beforeId: list.at(-1).id }, i === list.length - 1))),
  { title: 'Move task', onClose: refocusOpener(opener) });
}

export const priorityMark = (p, text) => h('span', { class: ['todo-prio', `is-${p}`] }, text);

export function openPrioritySheet(store, id) {
  const found = findTask(store, id);
  if (!found) { toast(GONE); return; }
  const { task } = found;
  const opener = document.activeElement;
  let close = () => {};
  const set = (priority) => store.updateTask(id, { priority });
  const pick = (p) => async () => {
    close();
    try { await set(p); } catch { toast('Couldn’t save that. It may have been deleted.'); return; }
    toast(`Priority of “${short(task.title)}”: ${PRIORITY_SHORT[p].toLowerCase()}`, { action: { label: 'Undo', onClick: () => set(task.priority).then(() => refocusId(`prio-${id}`)).catch(() => toast('Couldn’t undo that.')) } });
  };
  close = openSheet(h('div', { class: 'move-sheet' },
    h('p', { class: 'todo-wrap' }, h('strong', null, task.title)),
    h('ul', { class: 'pick-list', 'aria-label': 'Priorities' }, [...PRIORITIES].reverse().map((p) => h('li', null, p === task.priority
      ? h('p', { class: 'pick is-current', 'aria-current': 'true' }, priorityMark(p, PRIORITY_SHORT[p]), h('span', { class: 'muted' }, 'Set now'))
      : h('button', { type: 'button', class: 'pick', onClick: pick(p) }, priorityMark(p, PRIORITY_SHORT[p])))))),
  { title: 'Priority', onClose: refocusOpener(opener) });
}

/** The control to focus once this task has gone from the screen: the next one, else the one before. */
export function neighbourOf(id) {
  const ids = [...document.querySelectorAll('.task-open')].map((el) => el.id);
  const at = ids.indexOf(`open-${id}`);
  return at < 0 ? null : ids[at + 1] ?? ids[at - 1] ?? null;
}

/** Delete with Undo. Resolves true if it was deleted. */
export async function deleteTaskWithUndo(store, task) {
  try { await store.deleteTask(task.id); } catch { toast('Couldn’t delete that. It may already be gone.'); return false; }
  toast(`Deleted ${short(task.title)}`, {
    action: {
      label: 'Undo',
      onClick: () => store.restoreTask(task.id).then(() => { refocusId(`open-${task.id}`); toast(`Restored ${short(task.title)}`); })
        .catch(() => toast('Couldn’t restore it. Its board may have been deleted.')),
    },
  });
  return true;
}
