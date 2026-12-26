// Categories sheet: rename any category, hide/show, add and delete custom spend categories. All rules
// live in js/categories.js; changes are saved as the `categories` setting. The list repaints on store
// notifications; name forms open in their own sheet so a repaint never wipes typing.
import { animateRedraw } from '../motion.js';
import { h, icon, chips, openSheet, toast } from './dom.js';
import {
  categoriesFor, categoryConfig, addCategory, renameCategory, setCategoryHidden, deleteCategory, CATEGORY_GLYPHS, CATEGORY_MAX,
} from '../categories.js';
import { uid, errorLine } from './entry-sheet-parts.js';

let kind = 'spend'; // survives reopening the sheet in this session

export function openCategoriesSheet(store) {
  const host = h('div', { class: 'cat-host' });
  const tabs = chips({
    label: 'Category type', value: kind, className: 'seg-track cat-kind',
    options: [{ value: 'spend', label: 'Spending' }, { value: 'income', label: 'Income' }],
    onChange: (v) => { kind = v; paint(); },
  });
  const addBtn = h('button', { type: 'button', class: 'btn', 'aria-haspopup': 'dialog', onClick: () => openNameSheet(store, null) },
    icon('plus', { size: 18 }), 'New category');

  function paint() {
    const focusKey = document.activeElement?.dataset?.key;
    const s = store.state.settings;
    const uses = new Map();
    for (const r of [...store.state.entries, ...store.state.rules]) {
      if (r.kind === kind && r.categoryId) uses.set(r.categoryId, (uses.get(r.categoryId) ?? 0) + 1);
    }
    addBtn.hidden = kind !== 'spend';
    animateRedraw(host, () => host.replaceChildren(h('ul', { class: 'cat-list' }, categoriesFor(s, kind, { includeHidden: true }).map((c) => {
      const n = uses.get(c.id) ?? 0;
      const meta = [c.builtIn ? null : 'Yours', c.hidden ? 'Not in the Add sheet' : null, n ? `Used ${n} time${n > 1 ? 's' : ''}` : 'Not used yet']
        .filter(Boolean).join('. ');
      return h('li', { class: ['cat-row', c.hidden && 'is-hidden'], dataset: { motion: `cat-${c.id}` } },
        h('span', { class: 'cat-ico', 'aria-hidden': 'true' }, c.icon),
        h('span', { class: 'cat-text' }, h('span', { class: 'cat-label' }, c.label, c.hidden && h('span', { class: 'tag' }, 'Hidden')), h('span', { class: 'cat-meta' }, meta)),
        h('span', { class: 'cat-actions' },
          h('button', {
            type: 'button', class: 'icon-btn expands', 'aria-haspopup': 'dialog', dataset: { key: `ren-${c.id}`, label: 'Rename' }, 'aria-label': `Rename ${c.label}`,
            onClick: () => openNameSheet(store, c),
          }, icon('edit', { size: 20 })),
          c.id !== 'other' && h('button', {
            type: 'button', class: 'icon-btn', dataset: { key: `hide-${c.id}` }, 'aria-pressed': String(c.hidden),
            'aria-label': c.hidden ? `Show ${c.label} in the Add sheet` : `Hide ${c.label} from the Add sheet`,
            onClick: () => toggleHidden(store, c),
          }, icon(c.hidden ? 'eyeOff' : 'eye', { size: 20 })),
          !c.builtIn && h('button', {
            type: 'button', class: 'icon-btn is-danger expands', dataset: { key: `del-${c.id}`, label: 'Delete' }, 'aria-label': `Delete ${c.label}`,
            onClick: () => remove(store, c),
          }, icon('trash', { size: 20 }))));
    }))));
    if (focusKey) host.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  }

  const off = store.subscribe(paint);
  paint();
  return openSheet(h('div', { class: 'cats-sheet' },
    tabs,
    h('p', { class: 'field-help' }, 'Hidden categories leave the Add sheet but past entries keep them. A category that’s in use can be hidden, not deleted.'),
    host,
    h('div', { class: 'cat-add' }, addBtn)), { title: 'Categories', onClose: off });
}

async function save(store, config) {
  await store.setSetting('categories', config);
}

async function toggleHidden(store, c) {
  try {
    await save(store, setCategoryHidden(store.state.settings, c.kind, c.id, !c.hidden));
    toast(c.hidden ? `${c.label} is back in the Add sheet` : `${c.label} is hidden from the Add sheet`);
  } catch (e) { toast(e.message || 'Couldn’t change it. Try again.'); }
}

async function remove(store, c) {
  const before = categoryConfig(store.state.settings);
  let next;
  try { next = deleteCategory(store.state.settings, c.id, store.state.entries, store.state.rules); } catch (e) {
    if (e.message === 'InUse') return offerHide(store, c);
    toast('Built-in categories can be hidden, not deleted.');
    return;
  }
  try { await save(store, next); } catch { toast('Couldn’t delete it. Try again.'); return; }
  toast(`Deleted ${c.label}`, {
    action: {
      label: 'Undo',
      onClick: () => {
        // Put it back without undoing anything else changed meanwhile.
        const cur = categoryConfig(store.state.settings);
        const item = before.custom.find((x) => x.id === c.id);
        if (!item || cur.custom.some((x) => x.id === c.id)) return;
        save(store, { ...cur, custom: [...cur.custom, item], hidden: before.hidden.includes(`spend:${c.id}`) ? [...cur.hidden, `spend:${c.id}`] : cur.hidden })
          .then(() => toast(`Restored ${c.label}`)).catch(() => toast('Couldn’t restore it.'));
      },
    },
  });
}

function offerHide(store, c) {
  let close = () => {};
  const content = h('div', { class: 'confirm' },
    h('p', null, `${c.label} is used by entries or repeating items, so it can’t be deleted.`),
    h('p', { class: 'muted' }, 'Hide it instead: it leaves the Add sheet, and past entries keep their category.'),
    h('div', { class: 'confirm-actions' },
      h('button', { type: 'button', class: 'btn', onClick: () => close() }, 'Cancel'),
      !c.hidden && h('button', {
        type: 'button', class: 'btn btn-primary', autofocus: true,
        onClick: async () => { close(); await toggleHidden(store, c); },
      }, icon('eyeOff', { size: 18 }), 'Hide instead')));
  close = openSheet(content, { title: `Can’t delete ${c.label}` });
}

/** Rename (cat given) or add a custom spend category (cat null). */
function openNameSheet(store, cat) {
  const ids = { name: uid('cat-name'), err: uid('cat-err'), glyph: uid('cat-glyph') };
  const err = errorLine(ids.err);
  let glyph = CATEGORY_GLYPHS[0];
  const input = h('input', {
    id: ids.name, class: 'input', type: 'text', maxlength: CATEGORY_MAX, autocomplete: 'off', autofocus: true,
    value: cat?.label ?? '', placeholder: cat ? '' : 'e.g. Pets', 'aria-describedby': `${ids.err} ${ids.name}-help`, onInput: () => err.clear(),
  });
  const glyphs = !cat && chips({
    labelledby: ids.glyph, value: glyph, className: 'glyph-chips',
    options: CATEGORY_GLYPHS.map((g) => ({ value: g, label: g })),
    onChange: (v) => { glyph = v; },
  });
  let close = () => {};
  const form = h('form', {
    class: 'entry-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      let config; let label;
      try {
        if (cat) config = renameCategory(store.state.settings, cat.kind, cat.id, input.value);
        else ({ config } = addCategory(store.state.settings, { name: input.value, icon: glyph }));
        label = input.value.trim().replace(/\s+/g, ' ');
      } catch (x) { err.show(x.message, input); return; }
      try { await save(store, config); } catch { err.show('Couldn’t save. Try again.'); return; }
      close();
      toast(cat ? `Renamed to ${label}` : `Added ${label}`);
    },
  },
  h('div', { class: 'field' },
    h('label', { class: 'field-label', for: ids.name }, 'Name'), input,
    h('p', { id: `${ids.name}-help`, class: 'field-help' }, `Up to ${CATEGORY_MAX} characters.${cat?.builtIn ? ' Use the original name to undo a rename.' : ''}`)),
  glyphs && h('div', { class: 'field' }, h('p', { id: ids.glyph, class: 'field-label' }, 'Symbol'), glyphs),
  h('div', { class: 'form-foot' }, err.box, h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, cat ? 'Save name' : 'Add category')));
  close = openSheet(form, { title: cat ? `Rename ${cat.label}` : 'New spending category' });
  return close;
}
