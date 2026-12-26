// Add or edit a column: its name and whether it marks tasks as done. Deleting one asks first, naming
// where its tasks go, and can be undone.
import { h, openSheet, toast } from './dom.js';
import { columnFromForm, columnDeleteText, columnDoneText } from './task-form.js';
import { discardGuard } from './task-sheet-parts.js';
import { refocusId } from './todos-actions.js';
import { errorLine, refocusOpener, uid } from './entry-sheet-parts.js';
import { short } from './todos-text.js';
import { LIMITS } from '../todos.js';

const GONE = 'That column is no longer here.';

export function openColumnSheet(store, boardId, columnId = null) {
  const boardNow = () => store.state.boards.find((b) => b.id === boardId);
  const colNow = () => boardNow()?.columns.find((c) => c.id === columnId);
  const col = columnId ? colNow() : null;
  if (!boardNow() || (columnId && !col)) { toast(GONE); return; }
  const opener = document.activeElement;
  const ids = { err: uid('col-err'), name: uid('col-name'), help: uid('col-help'), fx: uid('col-fx'), min: uid('col-min') };
  const err = errorLine(ids.err);
  const count = () => store.listTasks(boardId).filter((t) => t.columnId === columnId).length;
  let close = () => {};
  let saving = false;
  let settled = false;
  const name = h('input', { id: ids.name, class: 'input', type: 'text', maxlength: LIMITS.columnName, autocomplete: 'off', value: col?.name ?? '', placeholder: 'e.g. Waiting', autofocus: !col, 'aria-describedby': `${ids.help} ${ids.err}`, onInput: () => err.clear() });
  const effect = h('span', { id: ids.fx, class: 'field-help', role: 'status' });
  const done = h('input', { type: 'checkbox', class: 'switch', checked: !!col?.done, onChange: () => { effect.textContent = col ? columnDoneText(col.done, done.checked, count()) : ''; } });
  done.checked = !!col?.done;

  async function save() {
    if (saving) return;
    const board = boardNow();
    if (!board || (columnId && !colNow())) { err.show('This column was deleted on another device. Close the sheet to see the latest.'); return; }
    const r = columnFromForm({ name: name.value, done: done.checked }, board, columnId);
    if (!r.ok) { err.show(r.error, name); return; }
    saving = true;
    try {
      await store.updateBoard(boardId, { columns: columnId ? board.columns.map((c) => (c.id === columnId ? { ...c, ...r.rec } : c)) : [...board.columns, r.rec] });
    } catch { saving = false; err.show('Couldn’t save the column. Try again.'); return; }
    settled = true;
    close();
    toast(`${columnId ? 'Saved' : 'Added'} ${short(r.rec.name)}`);
  }
  const tooFew = col && boardNow().columns.length <= LIMITS.columnsMin;
  const del = col && h('button', { type: 'button', class: 'btn btn-danger-quiet delete-btn', 'aria-haspopup': 'dialog', 'aria-describedby': tooFew ? ids.min : null, disabled: tooFew, onClick: () => openColumnDelete(store, boardId, columnId, () => { settled = true; close(); }) }, 'Delete');
  if (tooFew) del.disabled = true;

  close = openSheet(h('form', { class: 'entry-form todo-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.name }, 'Name'), name, h('p', { id: ids.help, class: 'field-help' }, `Up to ${LIMITS.columnName} characters.`)),
    h('label', { class: 'switch-row' }, done, h('span', null, h('span', { class: 'switch-label' }, 'Tasks here are done'), h('span', { class: 'field-help' }, 'Moving a task here completes it.'), effect)),
    tooFew && h('p', { id: ids.min, class: 'field-help' }, `A board needs at least ${LIMITS.columnsMin} columns, so this one can’t be deleted.`),
    h('div', { class: ['form-foot', col && 'has-delete'] }, err.box, h('div', { class: 'foot-actions' }, del, h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, col ? 'Save changes' : 'Add column')))),
  { title: col ? 'Edit column' : 'New column', onClose: refocusOpener(opener), guard: discardGuard(() => !settled && (name.value !== (col?.name ?? '') || done.checked !== !!col?.done)) });
}

/** Asks on top of the column sheet, which stays as it was unless the column is deleted. */
function openColumnDelete(store, boardId, columnId, onDeleted) {
  const board = store.state.boards.find((b) => b.id === boardId);
  const col = board?.columns.find((c) => c.id === columnId);
  if (!col) { toast(GONE); return; }
  let close = () => {};
  const remove = async () => {
    close();
    let undo;
    try { undo = await store.deleteColumn(boardId, columnId); } catch (e) {
      toast(e?.message === 'InvalidBoard' ? `A board needs at least ${LIMITS.columnsMin} columns.` : 'Couldn’t delete the column. It may already be gone.');
      return;
    }
    onDeleted();
    refocusId(`col-${undo.movedTo}`);
    toast(`Deleted ${short(col.name)}`, { action: { label: 'Undo', onClick: () => store.restoreColumn(undo).then(() => { refocusId(`col-${columnId}`); toast(`Restored ${short(col.name)}`); })
      .catch((e) => toast(e?.message === 'InvalidBoard' ? `Couldn’t restore it: a board has up to ${LIMITS.columnsMax} columns.` : 'Couldn’t restore the column.')) } });
  };
  close = openSheet(h('div', { class: 'confirm' },
    h('p', null, h('strong', { class: 'todo-wrap' }, col.name)),
    h('p', { class: 'todo-wrap' }, columnDeleteText(board, columnId, store.listTasks(boardId).filter((t) => t.columnId === columnId).length)),
    h('p', { class: 'muted' }, 'You can undo this for a few seconds afterwards.'),
    h('div', { class: 'confirm-actions' },
      h('button', { type: 'button', class: 'btn', autofocus: true, onClick: () => close() }, 'Cancel'),
      h('button', { type: 'button', class: 'btn btn-danger', onClick: remove }, 'Delete column'))),
  { title: 'Delete this column?' });
}
