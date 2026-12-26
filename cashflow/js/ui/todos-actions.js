// To-dos writes that come with a toast: tick a task, archive or delete a space or board, clear demo data.
// Every one of them can be undone from its toast (clearing demo data asks nothing: it only removes examples).
import { h, icon, openSheet, toast } from './dom.js';
import { refocusOpener } from './entry-sheet-parts.js';
import { deleteImpact, impactText } from './todos-vm.js';
import { short } from './todos-text.js';
import { isDone } from '../todos.js';
import { parseRoute, parseTodosRoute, todosHref } from '../routes.js';

// What differs between the two kinds; kind is also the store name.
const KINDS = {
  spaces: { noun: 'space', update: 'updateSpace', del: 'deleteSpace', restore: 'restoreSpace' },
  boards: { noun: 'board', update: 'updateBoard', del: 'deleteBoard', restore: 'restoreBoard' },
};

/**
 * If the screen shows the space or board that is about to go, move to Today first. Returns a function
 * that goes back to it (for Undo), or does nothing if we never left; it returns whether it went.
 */
function stepAside(store, kind, id) {
  const { boardId } = parseTodosRoute(location.hash);
  const shown = parseRoute(location.hash) === 'todos' && boardId && store.state.boards.find((b) => b.id === boardId);
  if (!shown || (kind === 'boards' ? shown.id : shown.spaceId) !== id) return () => false;
  const from = location.hash;
  location.hash = todosHref();
  return () => {
    if (location.hash !== todosHref()) return false;
    location.hash = from;
    return true;
  };
}

// ---------------------------------------------------------------- tasks
const busy = new Set(); // one tick at a time per task
/** Focus the first of these ids that is on screen once the page has re-rendered, if focus went with the old one. */
export const refocusId = (...ids) => setTimeout(() => {
  const active = document.activeElement;
  if (active && active !== document.body && active.id !== 'main') return;
  [...ids, 'main'].map((id) => document.getElementById(id)).find((el) => el && el.offsetParent !== null)?.focus({ preventScroll: true });
}, 0);
/** After Undo brought a space or board back: focus its own control. went: the hash changed too, so wait for that. */
function refocusRecord(kind, id, went) {
  const go = () => refocusId(...(kind === 'spaces' ? [`side-edit-${id}`] : [`edit-board-${id}`, `side-board-${id}`]), 'todo-pick');
  if (went) window.addEventListener('hashchange', go, { once: true }); else go();
}

/** Move a task (an item of todosViewModel().today) to its board's first done column. nextId: element to focus after it. */
export async function completeTask(store, item, nextId) {
  if (busy.has(item.id)) return;
  if (!item.doneColumnId) { toast(`“${short(item.boardName)}” has no column marked as done, so its tasks can’t be ticked off here.`); return; }
  const list = store.listTasks(item.boardId);
  const cur = list.find((t) => t.id === item.id);
  if (!cur) { toast('That task is no longer here.'); return; }
  if (isDone(store.state.boards.find((b) => b.id === item.boardId), cur)) { toast('That task is already done.'); return; }
  const back = { columnId: cur.columnId, order: cur.order }; // the key, not the neighbours: they may be ticked too
  const hadFocus = document.activeElement?.id === `tick-${item.id}`;
  busy.add(item.id);
  try { await store.moveTask(item.id, { columnId: item.doneColumnId }); } catch {
    toast('Couldn’t save that. Try again.');
    return;
  } finally { busy.delete(item.id); }
  if (hadFocus) refocusId(nextId);
  toast(`Done: ${short(item.title)}`, {
    action: {
      label: 'Undo',
      onClick: () => store.moveTask(item.id, back).then(() => refocusId(`tick-${item.id}`)).catch(() => toast('Couldn’t undo that.')),
    },
  });
}

// ---------------------------------------------------------------- spaces and boards
export async function setArchived(store, kind, rec, archived, opener = null) {
  const k = KINDS[kind];
  const back = archived ? stepAside(store, kind, rec.id) : () => false;
  const failed = () => toast(`Couldn’t change the ${k.noun}. It may have been deleted on another device.`);
  try { await store[k.update](rec.id, { archived }); } catch { back(); failed(); return; }
  toast(archived ? `Archived ${short(rec.name)}. Its tasks are out of Today.` : `Unarchived ${short(rec.name)}`, {
    returnTo: opener,
    action: { label: 'Undo', onClick: () => store[k.update](rec.id, { archived: !archived }).then(() => refocusRecord(kind, rec.id, back())).catch(failed) },
  });
}

/** Asks first, saying exactly what goes with it. */
export function openDeleteSheet(store, kind, rec, opener = null) {
  const k = KINDS[kind];
  let close = () => {};
  const remove = async () => {
    close();
    const back = stepAside(store, kind, rec.id);
    try { await store[k.del](rec.id); } catch { back(); toast(`Couldn’t delete the ${k.noun}. It may already be gone.`); return; }
    toast(`Deleted ${short(rec.name)}`, {
      returnTo: opener,
      action: {
        label: 'Undo',
        onClick: () => store[k.restore](rec.id).then(() => { refocusRecord(kind, rec.id, back()); toast(`Restored ${short(rec.name)}`); })
          .catch((e) => toast(e?.message === 'DuplicateSpace' ? 'Couldn’t restore: another space now has that name.' : `Couldn’t restore the ${k.noun}.`)),
      },
    });
  };
  close = openSheet(h('div', { class: 'confirm' },
    h('p', null, h('strong', { class: 'todo-wrap' }, rec.name)),
    h('p', null, impactText(kind, deleteImpact(store.state, kind, rec.id))),
    h('p', { class: 'muted' }, 'You can undo this for a few seconds afterwards. To keep it but hide it, archive it instead.'),
    h('div', { class: 'confirm-actions' },
      h('button', { type: 'button', class: 'btn', autofocus: true, onClick: () => close() }, 'Cancel'),
      h('button', { type: 'button', class: 'btn btn-danger', onClick: remove }, `Delete ${k.noun}`))),
  { title: `Delete this ${k.noun}?`, onClose: refocusOpener(opener) });
}

/** Archive and Delete buttons of an edit sheet. close: closes that sheet. */
export function recordActions(store, kind, rec, close, opener) {
  return [
    h('button', { type: 'button', class: 'btn btn-danger-quiet delete-btn', 'aria-haspopup': 'dialog', onClick: () => { close(); openDeleteSheet(store, kind, rec, opener); } }, 'Delete'),
    h('button', { type: 'button', class: 'btn', onClick: () => { close(); setArchived(store, kind, rec, !rec.archived, opener); } }, rec.archived ? 'Unarchive' : 'Archive'),
  ];
}

export function openArchivedSheet(store, { spaces, boards }) {
  const opener = document.activeElement;
  let close = () => {};
  const row = (kind, r, note) => h('li', { class: 'arch-row' },
    h('span', { class: 'arch-name' }, r.name, h('span', { class: 'muted' }, note)),
    h('button', { type: 'button', class: 'btn btn-small', 'aria-label': `Unarchive ${r.name}`, onClick: () => { close(); setArchived(store, kind, r, false, opener); } }, 'Unarchive'));
  close = openSheet(h('ul', { class: 'arch-list' },
    spaces.map((s) => row('spaces', s, 'Space')),
    boards.map((b) => row('boards', b, `Board in ${b.spaceName}`))),
  { title: 'Archived', onClose: refocusOpener(opener) });
}

// ---------------------------------------------------------------- demo
export const demoTag = () => h('span', { class: 'demo-tag' }, 'Demo');

/** Says that what is on screen is only an example, with the way to be rid of it. */
export function demoNote(store, text) {
  return h('div', { class: 'banner todo-demo', role: 'region', 'aria-label': 'Demo data' },
    icon('info', { size: 18 }),
    h('p', null, text),
    h('button', {
      type: 'button', class: 'btn-link',
      onClick: async () => {
        try { await store.clearDemo(); toast('Demo data cleared'); } catch (e) {
          toast(e?.message === 'DemoInUse' ? 'Can’t clear demo data: some of your own records use it.' : 'Couldn’t clear demo data. Try again.');
        }
      },
    }, 'Clear all demo data'));
}
