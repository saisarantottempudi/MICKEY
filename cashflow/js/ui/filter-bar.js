// Search and filters above a board's views. Everything that is on shows as a chip with its own remove
// button, and the count says how much is hidden. State is in memory only (boardSession).
import { h, icon, chips, openSheet } from './dom.js';
import { NO_FILTERS, DUE_FILTERS, activeFilters, applyFilters, boardSession, isFiltering, knownFilters } from './task-filters.js';
import { toggleChips } from './task-sheet-parts.js';
import { priorityMark } from './task-actions.js';
import { refocusOpener, uid } from './entry-sheet-parts.js';
import { plural, PRIORITY_SHORT } from './todos-text.js';
import { PRIORITIES } from '../todos.js';

const DEBOUNCE_MS = 200;
const ANY = 'any';

/**
 * The filter bar with a view under it. draw(tasks, {board, session, shown, total, clear}) -> HTMLElement gets
 * the settled tasks that pass; shown(task) is null when nothing is filtered. It is called again when the
 * filters change, without touching the bar, so typing isn't interrupted. The calendar uses it too.
 */
export function filteredView({ store, today }, boardId, draw) {
  const session = boardSession(boardId);
  const boardNow = () => store.state.boards.find((b) => b.id === boardId);
  const results = h('div', { class: 'view-body' });
  const active = h('div', { class: 'filter-active' });
  const count = h('p', { class: 'filter-count muted', role: 'status' });

  function refresh() {
    const board = boardNow();
    if (!board) return;
    session.filters = knownFilters(session.filters, board.labels);
    const { filters } = session;
    const on = isFiltering(filters);
    const tasks = store.listTasks(boardId);
    const some = on ? applyFilters(tasks, filters, today) : tasks;
    count.textContent = on ? `${some.length} of ${plural(tasks.length, 'task')}` : plural(tasks.length, 'task');
    const list = activeFilters(filters, board.labels);
    active.hidden = !list.length;
    active.replaceChildren(...list.map((f) => h('button', { type: 'button', class: 'filter-chip', 'data-tone': f.tone ?? null, 'aria-label': `Remove filter: ${f.text}`, onClick: () => { set(f.without); toFilter(); } },
      h('span', null, f.text), icon('close', { size: 16 }))),
    ...(list.length ? [h('button', { type: 'button', class: 'btn-link', onClick: clear }, 'Clear filters')] : []));
    results.replaceChildren(draw(some, { board, session, total: tasks.length, clear, shown: on ? (t) => applyFilters([t], filters, today).length > 0 : null }));
  }
  function set(filters) {
    clearTimeout(session.timer);
    session.filters = filters;
    session.text = filters.query;
    if (search.value !== session.text) search.value = session.text;
    refresh();
  }
  // Not the search field: on a phone that would bring the keyboard up.
  const toFilter = () => filterBtn.focus({ preventScroll: true });
  const clear = () => { set(NO_FILTERS); toFilter(); };
  session.refresh = refresh; // the newest one: a page redraw may land between typing and the timer

  const old = document.getElementById('task-search');
  const caret = old && old === document.activeElement ? [old.selectionStart, old.selectionEnd] : null;
  const search = h('input', {
    id: 'task-search', class: 'input', type: 'search', placeholder: 'Search tasks', 'aria-label': 'Search titles and checklists', autocomplete: 'off', enterkeyhint: 'search', maxlength: 100, value: session.text,
    onInput: () => {
      session.text = search.value;
      clearTimeout(session.timer);
      session.timer = setTimeout(() => { session.filters = { ...session.filters, query: session.text }; session.refresh(); }, DEBOUNCE_MS);
    },
  });
  if (caret) queueMicrotask(() => { if (document.activeElement === search) search.setSelectionRange?.(...caret); });
  const filterBtn = h('button', { type: 'button', id: 'task-filter', class: 'btn', 'aria-haspopup': 'dialog', onClick: () => openFilterSheet({ session, boardNow, set, tasks: () => store.listTasks(boardId), today }) }, icon('filter', { size: 18 }), 'Filter');
  refresh();
  return h('div', { class: 'board-view' },
    h('div', { class: 'filter-bar', role: 'search', 'aria-label': 'Tasks on this board' }, h('div', { class: 'filter-search' }, icon('search', { size: 18 }), search), filterBtn, count),
    active, results);
}

function openFilterSheet({ session, boardNow, set, tasks, today }) {
  const opener = document.activeElement;
  const ids = { labels: uid('f-labels'), prio: uid('f-prio'), due: uid('f-due') };
  let close = () => {};
  const { labels } = boardNow();
  const show = h('button', { type: 'button', class: 'btn btn-primary save-btn', onClick: () => close() });
  const paint = () => { show.textContent = `Show ${plural(applyFilters(tasks(), session.filters, today).length, 'task')}`; };
  const change = (over) => { set({ ...session.filters, query: session.text, ...over }); paint(); };
  const flip = (key) => (value, on) => change({ [key]: on ? [...session.filters[key], value] : session.filters[key].filter((x) => x !== value) });
  const body = h('div');
  const build = () => body.replaceChildren(
    h('div', { class: 'entry-form' },
      labels.length > 0 && h('div', { class: 'field' }, h('p', { id: ids.labels, class: 'field-label' }, 'Labels: any of these'),
        toggleChips({ labelledby: ids.labels, options: labels.map((l) => ({ value: l.id, label: l.name, tone: l.color })), chosen: session.filters.labelIds, onToggle: flip('labelIds') })),
      h('div', { class: 'field' }, h('p', { id: ids.prio, class: 'field-label' }, 'Priority: any of these'),
        toggleChips({ labelledby: ids.prio, options: [...PRIORITIES].reverse().map((p) => ({ value: p, label: PRIORITY_SHORT[p], icon: priorityMark(p, '') })), chosen: session.filters.priority, onToggle: flip('priority') })),
      h('div', { class: 'field' }, h('p', { id: ids.due, class: 'field-label' }, 'Date'),
        chips({ labelledby: ids.due, value: session.filters.due ?? ANY, options: [{ value: ANY, label: 'Any date' }, ...Object.entries(DUE_FILTERS).map(([value, label]) => ({ value, label }))], onChange: (v) => change({ due: v === ANY ? null : v }) })),
      h('div', { class: 'form-foot' }, h('div', { class: 'foot-actions' },
        h('button', { type: 'button', class: 'btn delete-btn', onClick: () => { set(NO_FILTERS); build(); paint(); show.focus(); } }, 'Clear'), show))));
  build();
  paint();
  close = openSheet(body, { title: 'Filter tasks', onClose: refocusOpener(opener) });
}
