// New / edit board sheet: name, space, archive, delete. Validation is pure (boardFromForm in todos-vm.js).
import { h, openSheet, toast } from './dom.js';
import { boardFromForm } from './todos-vm.js';
import { recordActions } from './todos-actions.js';
import { short } from './todos-text.js';
import { uid, errorLine, refocusOpener } from './entry-sheet-parts.js';
import { DEFAULT_COLUMNS, LIMITS } from '../todos.js';
import { todosHref } from '../routes.js';

const ERRORS = {
  InvalidBoard: 'Some details can’t be saved. Check the form.',
  NotFound: 'That board or space was deleted on another device. Close the sheet to see the latest.',
};
const STARTING_COLUMNS = DEFAULT_COLUMNS().map((c) => c.name);

/** board: a record to edit; spaceId: the space chosen at first for a new one. A new board opens once added. */
export function openBoardSheet(store, board = null, spaceId = null) {
  const opener = document.activeElement;
  const ids = { err: uid('bd-err'), name: uid('bd-name'), help: uid('bd-help'), space: uid('bd-space'), demo: uid('bd-demo') };
  const err = errorLine(ids.err);
  let close = () => {};
  let saving = false;
  // Demo boards and real ones never share a space, so an existing board is only offered its own kind.
  const spaces = store.listSpaces().filter((s) => s.id === board?.spaceId || (!s.archived && (!board || !!s.isDemo === !!board.isDemo)));
  const chosen = board?.spaceId ?? spaceId ?? spaces[0]?.id;

  const name = h('input', {
    id: ids.name, class: 'input', type: 'text', maxlength: LIMITS.boardName, autocomplete: 'off', value: board?.name ?? '',
    placeholder: 'e.g. This month', autofocus: true, 'aria-describedby': `${ids.help} ${ids.err}`, onInput: () => err.clear(),
  });
  const space = h('select', { id: ids.space, class: 'input', 'aria-describedby': `${ids.demo} ${ids.err}`, onChange: () => { err.clear(); paint(); } },
    spaces.map((s) => h('option', { value: s.id, selected: s.id === chosen }, `${s.name}${s.isDemo ? ' (demo)' : ''}`)));
  const demo = h('p', { id: ids.demo, class: 'field-help' });
  const paint = () => {
    const isDemo = spaces.find((s) => s.id === space.value)?.isDemo;
    demo.textContent = isDemo ? 'Anything in a demo space is demo too: it isn’t synced, and it goes when you clear demo data.' : '';
    demo.hidden = !isDemo;
  };

  async function save() {
    if (saving) return;
    const r = boardFromForm({ name: name.value, spaceId: space.value }, store.state, board?.id ?? null);
    if (!r.ok) { err.show(r.error, r.field === 'name' ? name : space); return; }
    saving = true;
    let rec;
    try {
      rec = board ? await store.updateBoard(board.id, r.rec) : await store.addBoard(r.rec);
    } catch (e) {
      saving = false;
      err.show(ERRORS[e?.message] ?? 'Couldn’t save the board. Try again.');
      return;
    }
    close();
    toast(board ? `Saved ${short(rec.name)}` : `Added ${short(rec.name)}`);
    if (!board) {
      document.activeElement?.blur(); // out of the closing sheet, so the router puts focus on the new board
      location.hash = todosHref(rec.id);
    }
  }

  const form = h('form', { class: 'entry-form todo-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.name }, 'Name'), name,
      h('p', { id: ids.help, class: 'field-help' }, `Up to ${LIMITS.boardName} characters.${board ? '' : ` It starts with ${STARTING_COLUMNS.length} columns: ${STARTING_COLUMNS.join(', ')}.`}`)),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.space }, 'Space'), space, demo),
    h('div', { class: ['form-foot', board && 'has-delete'] }, err.box, h('div', { class: 'foot-actions' },
      board && recordActions(store, 'boards', board, () => close(), opener),
      h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, board ? 'Save changes' : 'Add board'))));
  paint();
  close = openSheet(form, { title: board ? 'Edit board' : 'New board', onClose: refocusOpener(opener) });
  return close;
}
