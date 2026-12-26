// A board's labels: create, rename, recolour, remove. Nothing changes until Save.
import { h, icon, openSheet, toast } from './dom.js';
import { labelsFromForm } from './task-form.js';
import { discardGuard } from './task-sheet-parts.js';
import { errorLine, refocusOpener, uid } from './entry-sheet-parts.js';
import { COLOR_NAMES } from './space-icons.js';
import { LIMITS, TODO_COLORS } from '../todos.js';
import { plural } from './todos-text.js';

/** onSaved runs once the board has its new labels. */
export function openLabelsSheet(store, boardId, onSaved = () => {}) {
  const boardNow = () => store.state.boards.find((b) => b.id === boardId);
  if (!boardNow()) { toast('That board is no longer here.'); return; }
  const opener = document.activeElement;
  const err = errorLine(uid('lb-err'));
  const opened = boardNow().labels.map((l) => ({ ...l }));
  let rows = opened.map((l) => ({ ...l }));
  let close = () => {};
  let saving = false;
  let saved = false;
  const uses = (id) => store.listTasks(boardId).filter((t) => t.labelIds.includes(id)).length;
  const list = h('ul', { class: 'label-list' });
  const note = h('p', { class: 'field-help', role: 'status' });
  const add = h('button', { type: 'button', class: 'btn', onClick: () => {
    const color = TODO_COLORS.find((c) => !rows.some((r) => r.color === c)) ?? TODO_COLORS[0];
    rows.push({ name: '', color });
    paint();
    list.querySelectorAll('input').item?.(rows.length - 1)?.focus();
  } }, icon('plus', { size: 18 }), 'Add label');

  function row(l, i) {
    const swatch = h('span', { class: 'swatch', 'data-tone': l.color, 'aria-hidden': 'true' });
    const name = h('input', { class: 'input', type: 'text', maxlength: LIMITS.labelName, autocomplete: 'off', value: l.name, 'aria-label': `Name of label ${i + 1}`, 'aria-describedby': err.box.id, onInput: () => { l.name = name.value; err.clear(); } });
    name.value = l.name;
    const color = h('select', { class: 'input', 'aria-label': `Colour of label ${i + 1}`, onChange: () => { l.color = color.value; swatch.setAttribute('data-tone', l.color); } },
      TODO_COLORS.map((c) => h('option', { value: c, selected: c === l.color }, COLOR_NAMES[c])));
    return h('li', { class: 'label-row' }, swatch, name, color,
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remove label ${l.name || i + 1}`, onClick: () => {
        rows = rows.filter((x) => x !== l);
        const n = l.id ? uses(l.id) : 0;
        paint(n ? `Saving takes “${l.name}” off ${plural(n, 'task')}.` : '');
        (add.disabled ? list.querySelector('input') : add)?.focus();
      } }, icon('trash', { size: 18 })));
  }
  function paint(extra = '') {
    err.clear();
    list.hidden = !rows.length;
    list.replaceChildren(...rows.map(row));
    add.disabled = rows.length >= LIMITS.labels;
    note.textContent = [`${rows.length} of ${LIMITS.labels} labels.`, extra].filter(Boolean).join(' ');
  }

  async function save() {
    if (saving) return;
    const r = labelsFromForm(rows);
    if (!r.ok) { err.show(r.error, [...list.querySelectorAll('input')][r.index]); return; }
    const board = boardNow();
    // Labels another device added while this was open stay.
    const added = (board?.labels ?? []).filter((l) => !opened.some((o) => o.id === l.id));
    const all = labelsFromForm([...r.labels, ...added]);
    if (!all.ok) { err.show(`Labels were added on another device meanwhile. ${all.error}`); return; }
    saving = true;
    try { await store.updateBoard(boardId, { labels: all.labels }); } catch {
      saving = false;
      err.show('Couldn’t save the labels. The board may have been deleted on another device.');
      return;
    }
    saved = true;
    onSaved();
    close();
  }
  paint();
  close = openSheet(h('form', { class: 'entry-form todo-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    h('div', { class: 'field' }, list, note, h('div', null, add)),
    h('div', { class: 'form-foot' }, err.box, h('div', { class: 'foot-actions' }, h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, 'Save labels')))),
  { title: 'Labels on this board', onClose: refocusOpener(opener), guard: discardGuard(() => !saved && JSON.stringify(rows) !== JSON.stringify(opened)) });
}
