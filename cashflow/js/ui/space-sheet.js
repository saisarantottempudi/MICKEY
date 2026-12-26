// New / edit space sheet: name, icon, colour, archive, delete. Validation is pure (spaceFromForm in
// todos-vm.js); what is typed lives in the DOM of the sheet, so store notifications never touch it.
import { h, chips, openSheet, toast } from './dom.js';
import { spaceFromForm } from './todos-vm.js';
import { recordActions } from './todos-actions.js';
import { short } from './todos-text.js';
import { spaceIcon, SPACE_ICON_NAMES, COLOR_NAMES } from './space-icons.js';
import { uid, errorLine, refocusOpener } from './entry-sheet-parts.js';
import { LIMITS, SPACE_ICONS, TODO_COLORS } from '../todos.js';

const ERRORS = {
  DuplicateSpace: 'You already have a space with that name. Choose another name.',
  InvalidSpace: 'Some details can’t be saved. Check the form.',
  NotFound: 'This space was deleted on another device. Close the sheet to see the latest.',
};

/** space: a record to edit; preset: {name, icon, color} to fill in a new one (nothing is saved until Add). */
export function openSpaceSheet(store, space = null, preset = null) {
  const opener = document.activeElement;
  const start = { name: '', icon: SPACE_ICONS[0], color: TODO_COLORS[0], ...preset, ...space };
  const st = { icon: start.icon, color: start.color };
  const ids = { err: uid('sp-err'), name: uid('sp-name'), help: uid('sp-help'), icon: uid('sp-icon'), color: uid('sp-color') };
  const err = errorLine(ids.err);
  let close = () => {};
  let saving = false;

  const name = h('input', {
    id: ids.name, class: 'input', type: 'text', maxlength: LIMITS.spaceName, autocomplete: 'off', value: start.name,
    placeholder: 'e.g. Personal', autofocus: true, 'aria-describedby': `${ids.help} ${ids.err}`, onInput: () => err.clear(),
  });
  const icons = chips({
    labelledby: ids.icon, value: st.icon, className: 'icon-chips',
    options: SPACE_ICONS.map((id) => ({ value: id, label: '', icon: spaceIcon(id, { size: 22 }), ariaLabel: SPACE_ICON_NAMES[id] })),
    onChange: (v) => { st.icon = v; },
  });
  const colors = chips({
    labelledby: ids.color, value: st.color, className: 'tone-chips',
    options: TODO_COLORS.map((id) => ({ value: id, label: COLOR_NAMES[id], icon: h('span', { class: 'swatch', dataset: { tone: id } }) })),
    onChange: (v) => { st.color = v; },
  });

  async function save() {
    if (saving) return;
    const r = spaceFromForm({ name: name.value, ...st }, store.state, space?.id ?? null);
    if (!r.ok) { err.show(r.error, r.field === 'name' ? name : null); return; }
    saving = true;
    try {
      if (space) await store.updateSpace(space.id, r.rec); else await store.addSpace(r.rec);
    } catch (e) {
      saving = false;
      err.show(ERRORS[e?.message] ?? 'Couldn’t save the space. Try again.', e?.message === 'DuplicateSpace' ? name : null);
      return;
    }
    close();
    toast(space ? `Saved ${short(r.rec.name)}` : `Added ${short(r.rec.name)}`);
  }

  const form = h('form', { class: 'entry-form todo-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    space?.isDemo && h('p', { class: 'field-help' }, 'This is the demo space. It isn’t synced, and it goes when you clear demo data.'),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.name }, 'Name'), name,
      h('p', { id: ids.help, class: 'field-help' }, `Up to ${LIMITS.spaceName} characters.`)),
    h('div', { class: 'field' }, h('p', { id: ids.icon, class: 'field-label' }, 'Icon'), icons),
    h('div', { class: 'field' }, h('p', { id: ids.color, class: 'field-label' }, 'Colour'), colors),
    h('div', { class: ['form-foot', space && 'has-delete'] }, err.box, h('div', { class: 'foot-actions' },
      space && recordActions(store, 'spaces', space, () => close(), opener),
      h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, space ? 'Save changes' : 'Add space'))));
  close = openSheet(form, { title: space ? 'Edit space' : 'New space', onClose: refocusOpener(opener) });
  return close;
}
