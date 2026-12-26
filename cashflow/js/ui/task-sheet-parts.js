// Pieces of the to-dos forms: chips that toggle, a message per field, the checklist editor, and the
// question asked before unsaved edits are dropped.
import { h, icon, openSheet } from './dom.js';
import { uid } from './entry-sheet-parts.js';
import { LIMITS } from '../todos.js';

/** Chips of which any number can be on. options: [{value, label, tone?, icon?}]; onToggle(value, on). */
export function toggleChips({ labelledby, options, chosen, onToggle }) {
  return h('div', { class: 'chips toggle-chips', role: 'group', 'aria-labelledby': labelledby }, options.map((o) => {
    const btn = h('button', {
      type: 'button', class: 'chip', 'data-tone': o.tone ?? null, 'aria-pressed': String(chosen.includes(o.value)),
      onClick: () => { const on = btn.getAttribute('aria-pressed') !== 'true'; btn.setAttribute('aria-pressed', String(on)); onToggle(o.value, on); },
    }, o.tone && h('span', { class: 'swatch', 'aria-hidden': 'true' }), o.icon, h('span', { class: 'chip-label' }, o.label));
    return btn;
  }));
}

/**
 * One message under each field. fields: {name: control}; box(name) is the element to place, show(errors)
 * marks and explains every problem and focuses the first, clear(name) or clear() takes them away.
 */
export function fieldErrors(fields) {
  const boxes = Object.fromEntries(Object.entries(fields).map(([name, control]) => {
    const box = h('p', { id: uid(`err-${name}`), class: 'form-error', 'aria-live': 'polite' });
    if (control) control.setAttribute('aria-describedby', [control.getAttribute('aria-describedby'), box.id].filter(Boolean).join(' '));
    return [name, box];
  }));
  function clear(...names) {
    for (const n of names.length ? names : Object.keys(boxes)) {
      boxes[n].classList.remove('is-shown');
      boxes[n].replaceChildren();
      fields[n]?.removeAttribute('aria-invalid');
    }
  }
  return {
    box: (name) => boxes[name],
    clear,
    show(errors) {
      clear();
      const names = Object.keys(errors);
      for (const n of names) {
        boxes[n].replaceChildren(icon('alert', { size: 18 }), h('span', null, errors[n]));
        boxes[n].classList.add('is-shown');
        fields[n]?.setAttribute('aria-invalid', 'true');
      }
      fields[names.find((n) => fields[n])]?.focus();
    },
  };
}

/** For openSheet's guard: asks before closing when isDirty(). onDiscard runs if they agree. */
export const discardGuard = (isDirty, onDiscard = () => {}) => (close) => {
  if (!isDirty()) return false;
  const closeAsk = openSheet(h('div', { class: 'confirm' },
    h('p', null, 'Your changes haven’t been saved.'),
    h('div', { class: 'confirm-actions' },
      h('button', { type: 'button', class: 'btn', autofocus: true, onClick: () => closeAsk() }, 'Keep editing'),
      h('button', { type: 'button', class: 'btn btn-danger', onClick: () => { onDiscard(); closeAsk(); close(); } }, 'Discard changes'))),
  { title: 'Discard your changes?' });
  return true;
};

/**
 * Checklist editor over its own copy of items. Returns {el, input (the add field), value() -> items plus
 * whatever is typed but not added yet, so saving never loses it}. onEdit runs on every change.
 */
export function checklistEditor(initial, onEdit = () => {}) {
  let items = initial.map((c) => ({ ...c, id: c.id === 'typed' ? crypto.randomUUID() : c.id })); // 'typed': from a draft
  const list = h('ul', { class: 'check-list' });
  const count = h('p', { class: 'field-help', role: 'status' });
  const id = uid('check-add');
  const input = h('input', {
    id, class: 'input', type: 'text', maxlength: LIMITS.checklistText, autocomplete: 'off', enterkeyhint: 'done', onInput: onEdit,
    onKeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); add(); } },
  });
  const addBtn = h('button', { type: 'button', class: 'btn', 'aria-label': 'Add item', onClick: () => add() }, 'Add');
  const typed = () => input.value.trim();
  const full = () => items.length >= LIMITS.checklist;

  function add() {
    if (!typed() || full()) { input.focus(); return; }
    items.push({ id: crypto.randomUUID(), text: typed(), done: false });
    input.value = '';
    paint();
    input.focus();
    onEdit();
  }
  function change(next, focusId) {
    items = next;
    paint();
    const el = [focusId].flat().map((x) => list.querySelector(`#${x}`)).find((x) => x && !x.disabled);
    (el ?? input).focus();
    onEdit();
  }
  function row(c, i) {
    const text = h('input', {
      class: 'input', type: 'text', maxlength: LIMITS.checklistText, autocomplete: 'off', 'aria-label': `Item ${i + 1}`, value: c.text,
      onInput: () => { c.text = text.value; onEdit(); }, onKeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); input.focus(); } },
    });
    text.value = c.text;
    const box = h('input', { type: 'checkbox', class: 'switch', 'aria-label': `Done: ${c.text}`, checked: c.done, onChange: () => { c.done = box.checked; onEdit(); } });
    box.checked = c.done;
    const swap = (d) => () => { const next = [...items]; [next[i], next[i + d]] = [next[i + d], next[i]]; change(next, d < 0 ? [`up-${c.id}`, `dn-${c.id}`] : [`dn-${c.id}`, `up-${c.id}`]); };
    const btn = (key, name, glyph, off, onClick) => h('button', { type: 'button', id: `${key}-${c.id}`, class: 'icon-btn', 'aria-label': `${name}: ${c.text}`, disabled: off, onClick }, icon(glyph, { size: 18 }));
    const up = btn('up', 'Move up', 'up', i === 0, swap(-1));
    up.disabled = i === 0;
    const down = btn('dn', 'Move down', 'down', i === items.length - 1, swap(1));
    down.disabled = i === items.length - 1;
    const near = items[i + 1] ?? items[i - 1];
    return h('li', { class: 'check-row' }, h('label', { class: 'check-box' }, box), text,
      h('span', { class: 'check-tools' }, up, down, btn('rm', 'Remove', 'close', false, () => change(items.filter((x) => x !== c), near ? `rm-${near.id}` : []))));
  }
  function paint() {
    list.hidden = !items.length;
    list.replaceChildren(...items.map(row));
    addBtn.disabled = full();
    input.disabled = full();
    count.textContent = items.length ? `${items.length} of ${LIMITS.checklist} items${full() ? '. Remove one to add another.' : ''}` : '';
  }
  paint();
  return {
    el: h('div', { class: 'check-editor' }, list, h('div', { class: 'check-add' }, h('label', { class: 'field-help', for: id }, 'Add an item'), h('div', { class: 'check-add-row' }, input, addBtn)), count),
    input,
    value: () => [...items.map((c) => ({ ...c })), ...(typed() ? [{ id: 'typed', text: typed(), done: false }] : [])],
  };
}
