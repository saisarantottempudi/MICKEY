// To-dos navigation: Today, then every space with its boards. One list, shown in the sidebar (768px and
// wider) and, on phones, in a sheet opened from the top bar. DOM only: contents come from todosViewModel.
import { h, icon, openSheet } from './dom.js';
import { openSpaceSheet } from './space-sheet.js';
import { openBoardSheet } from './board-sheet.js';
import { demoTag, openArchivedSheet } from './todos-actions.js';
import { spaceGlyph } from './space-icons.js';
import { todosHref } from '../routes.js';

const collapsed = new Set(); // space ids; survives re-renders, not reloads

const count = (n, what) => n > 0 && h('span', { class: 'todo-count' }, String(n), h('span', { class: 'visually-hidden' }, ` ${what}`));

/**
 * where: 'side' | 'sheet' (keeps ids apart). leave(): called before anything that replaces the list
 * (a link followed, another sheet opened).
 */
function navList({ store }, vm, where, leave = () => {}) {
  const go = (fn) => () => { leave(); fn(); };
  const link = (id, href, active, ...children) => h('a', { id: `${where}-${id}`, class: ['todo-link', active && 'is-active'], href, 'aria-current': active ? 'page' : null, onClick: leave }, children);
  const add = (text, fn, label) => h('button', { type: 'button', class: 'todo-add', 'aria-haspopup': 'dialog', 'aria-label': label ?? null, onClick: go(fn) }, icon('plus', { size: 18 }), text);
  const onToday = !vm.current && !vm.missing;
  const archived = vm.archived.spaces.length + vm.archived.boards.length;

  const space = (s) => {
    const listId = `${where}-boards-${s.id}`;
    const list = h('ul', { id: listId, class: 'todo-boards', hidden: collapsed.has(s.id) },
      s.boards.map((b) => h('li', null, link(`board-${b.id}`, todosHref(b.id), b.id === vm.current?.id, h('span', { class: 'todo-name' }, b.name), count(b.open, 'open')))),
      h('li', null, add('New board', () => openBoardSheet(store, null, s.id), `New board in ${s.name}`)));
    const toggle = h('button', {
      type: 'button', class: 'todo-toggle', 'aria-expanded': String(!collapsed.has(s.id)), 'aria-controls': listId,
      onClick: () => {
        if (collapsed.has(s.id)) collapsed.delete(s.id); else collapsed.add(s.id);
        list.hidden = collapsed.has(s.id);
        toggle.setAttribute('aria-expanded', String(!list.hidden));
      },
    }, spaceGlyph(s, { small: true }), h('span', { class: 'todo-name' }, s.name), s.isDemo && demoTag(), icon('chevron', { size: 16 }));
    return h('li', { class: 'todo-space' },
      h('div', { class: 'todo-space-head' }, toggle,
        h('button', {
          type: 'button', id: `${where}-edit-${s.id}`, class: 'icon-btn', 'aria-haspopup': 'dialog', 'aria-label': `Edit space: ${s.name}`,
          onClick: go(() => { const rec = store.state.spaces.find((x) => x.id === s.id); if (rec) openSpaceSheet(store, rec); }),
        }, icon('more', { size: 20 }))),
      list);
  };

  return h('div', { class: 'todo-nav' },
    link('today', todosHref(), onToday, icon('todos', { size: 20 }), h('span', { class: 'todo-name' }, 'Today'), count(vm.counts.today + vm.counts.overdue, 'due or overdue')),
    vm.spaces.length > 0 && h('ul', { class: 'todo-spaces', 'aria-label': 'Spaces' }, vm.spaces.map(space)),
    add('New space', () => openSpaceSheet(store)),
    archived > 0 && h('button', { type: 'button', class: 'todo-add', 'aria-haspopup': 'dialog', onClick: go(() => openArchivedSheet(store, vm.archived)) },
      icon('archive', { size: 18 }), `Archived (${archived})`));
}

/** {side, top} for the app shell (see the view contract in dom.js). */
export function todosChrome(ctx, vm) {
  const title = vm.current?.name ?? (vm.missing ? 'Choose a board' : 'Today');
  const openPicker = () => {
    let close = () => {};
    // Focus leaves the closing sheet at once: the next sheet returns it here, a new route moves it to <main>.
    const leave = () => { close(); document.getElementById('todo-pick')?.focus({ preventScroll: true }); };
    close = openSheet(h('nav', { 'aria-label': 'Spaces and boards' }, navList(ctx, vm, 'sheet', leave)), { title: 'Spaces and boards' });
  };
  return {
    side: navList(ctx, vm, 'side'),
    top: h('button', { type: 'button', class: 'todo-pick', id: 'todo-pick', 'aria-haspopup': 'dialog', 'aria-label': `${title}: choose a space or board`, onClick: openPicker },
      h('span', { class: 'todo-name' }, title), icon('down', { size: 18 })),
  };
}
