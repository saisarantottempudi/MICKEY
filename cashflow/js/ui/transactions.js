// Activity screen (#/transactions). DOM only: rows come from transactionsViewModel (txn-vm.js).
// Filters live in module scope so they survive store re-renders. Typing in search updates the list
// in place (the input is never rebuilt while typing). The hash query opens it filtered:
// `?account=<id>`, `?category=<id>` and `&from=YYYY-MM-DD&to=YYYY-MM-DD` (Insights drill-down).
import { h, icon, chips, openSheet } from './dom.js';
import { transactionsViewModel, parseTxnQuery, DEFAULT_LIMIT } from './txn-vm.js';
import { openAddEntry } from './add-entry.js';
import { deleteEntryWithUndo } from './entry-sheet-parts.js';
import { categoriesFor, findCategory } from '../categories.js';
import { formatMoney } from '../format.js';

const KIND_OPTS = [
  { value: 'all', label: 'All' }, { value: 'spend', label: 'Spend' },
  { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfers' },
];
const fresh = () => ({ q: '', kind: 'all', categoryId: null, accountId: null, from: null, to: null });
let filters = fresh();
let limit = DEFAULT_LIMIT;
let appliedHash = null;
let searchTimer = null;
const SEARCH_DEBOUNCE_MS = 120;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const UNKNOWN_CATEGORY = 'Unknown category';
const findAny = (settings, id) => findCategory(settings, filters.kind === 'income' ? 'income' : 'spend', id)
  ?? findCategory(settings, 'income', id);
// A hand-typed or stale ?category= id gets a neutral label instead of a generic "Category".
const categoryLabel = (settings, id) => findAny(settings, id)?.label ?? UNKNOWN_CATEGORY;
const shortDate = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: iso.slice(0, 4) === new Date().toISOString().slice(0, 4) ? undefined : 'numeric' })
  .format(new Date(`${iso}T00:00:00Z`));

function applyHashQuery() {
  if (location.hash === appliedHash) return;
  appliedHash = location.hash;
  const q = parseTxnQuery(location.hash);
  if (Object.keys(q).length) { filters = { ...fresh(), ...q }; limit = DEFAULT_LIMIT; }
}
// Drop the ?account= query once the filter changes, without a hashchange (which would re-render).
function clearHashQuery() {
  if (/\?/.test(location.hash)) {
    history.replaceState(history.state, '', '#/transactions');
    appliedHash = location.hash;
  }
}

export function render(ctx) {
  applyHashQuery();
  const { store, today } = ctx;
  const listHost = h('div', { class: 'txn-results' });
  const filterHost = h('div', { class: 'txn-filters' });

  const paintList = () => {
    listHost.replaceChildren(...results(store, today, paintAll).filter(Boolean));
    // The no-match panel has its own "Clear search and filters": don't offer the same action twice.
    filterHost.querySelector('.clear-row')?.toggleAttribute('hidden', Boolean(listHost.querySelector('.txn-none')));
  };
  const paintAll = () => { filterHost.replaceChildren(...filterBar(store, paintAll).filter(Boolean)); paintList(); };

  const search = h('input', {
    id: 'txn-search', class: 'input search-input', type: 'search', value: filters.q, autocomplete: 'off',
    placeholder: 'Search notes, categories, accounts', 'aria-label': 'Search activity', enterkeyhint: 'search',
    // Debounced: the list repaints once typing pauses (~120 ms), not on every key.
    onInput: () => {
      filters.q = search.value; // kept at once, so a store re-render meanwhile doesn't drop keystrokes
      limit = DEFAULT_LIMIT;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { if (search.isConnected) paintAll(); }, SEARCH_DEBOUNCE_MS);
    },
  });
  const head = h('header', { class: 'page-head' },
    h('div', { class: 'page-title' }, h('h1', null, 'Activity')),
    h('a', { class: 'btn btn-primary', href: '#/add' }, icon('plus', { size: 20 }), 'Add'));
  // Nothing recorded yet: no search or filters to offer, just the way in.
  if (!store.state.entries.length) return h('div', { class: 'txn' }, head, emptyState(store));
  const root = h('div', { class: 'txn' },
    head,
    h('div', { class: 'txn-side' },
      h('div', { class: 'search-row' }, h('span', { class: 'search-icon', 'aria-hidden': 'true' }, icon('search', { size: 20 })), search),
      filterHost),
    listHost);
  paintAll();
  // A re-render rebuilds the field: keep the caret at the end if it had focus.
  requestAnimationFrame(() => { if (document.activeElement === search) search.setSelectionRange(search.value.length, search.value.length); });
  return root;
}

function filterBar(store, repaint) {
  const accounts = store.state.accounts;
  const accName = filters.accountId ? accounts.find((a) => a.id === filters.accountId)?.name ?? 'Deleted account' : null;
  const active = filters.kind !== 'all' || filters.categoryId || filters.accountId || filters.from || filters.q.trim();
  const settings = store.state.settings;
  const kinds = chips({
    label: 'Show', value: filters.kind, options: KIND_OPTS, className: 'chip-scroll kind-chips',
    onChange: (v) => {
      filters.kind = v;
      if (v === 'transfer') filters.categoryId = null;
      limit = DEFAULT_LIMIT;
      repaint();
      document.querySelector('.kind-chips [aria-checked="true"]')?.focus({ preventScroll: true });
    },
  });
  // Unset: "Category ▾". Set: the value only ("Groceries"), with its own ✕ to clear just that filter.
  const pickBtn = (id, label, value, onClick, onClear) => {
    if (!value) {
      return h('button', { type: 'button', id, class: 'chip pick-chip', 'aria-haspopup': 'dialog', onClick },
        h('span', { class: 'chip-label' }, label), icon('down', { size: 16 }));
    }
    return h('span', { class: 'chip pick-chip is-set' },
      h('button', { type: 'button', id, class: 'pick-open', 'aria-haspopup': 'dialog', 'aria-label': `${label}: ${value}. Change`, onClick },
        h('span', { class: 'chip-label' }, value)),
      h('button', {
        type: 'button', class: 'pick-clear', 'aria-label': `Clear ${label.toLowerCase()} filter`,
        onClick: () => { onClear(); limit = DEFAULT_LIMIT; clearHashQuery(); repaint(); document.getElementById(id)?.focus({ preventScroll: true }); },
      }, icon('close', { size: 16 })));
  };

  return [
    kinds,
    h('div', { class: 'pick-row chip-scroll', role: 'group', 'aria-label': 'Filter by' },
      filters.kind !== 'transfer' && pickBtn('pick-cat', 'Category', filters.categoryId ? categoryLabel(settings, filters.categoryId) : null,
        () => pickCategory(settings, repaint), () => { filters.categoryId = null; }),
      filters.from && dateChip(repaint),
      pickBtn('pick-acc', 'Account', accName, () => pickAccount(store, repaint), () => { filters.accountId = null; })),
    // Own line, never inside the horizontally scrolling chip row, so it can't be clipped off-screen.
    active && h('div', { class: 'clear-row' }, h('button', {
        type: 'button', class: 'btn-link clear-filters',
        onClick: () => {
          filters = fresh(); limit = DEFAULT_LIMIT; clearHashQuery();
          const s = document.getElementById('txn-search'); if (s) s.value = '';
          repaint();
          document.getElementById('txn-search')?.focus();
        },
      }, 'Clear filters')),
  ];
}

// Date range from an Insights drill-down: shown as a chip that can only be cleared (no picker).
function dateChip(repaint) {
  const text = filters.from === filters.to ? shortDate(filters.from) : `${shortDate(filters.from)} – ${shortDate(filters.to)}`;
  return h('span', { class: 'chip pick-chip is-set date-chip' },
    h('span', { class: 'pick-open pick-static' }, icon('calendar', { size: 16 }), h('span', { class: 'chip-label' }, text)),
    h('button', {
      type: 'button', class: 'pick-clear', 'aria-label': `Clear date filter, ${text}`,
      onClick: () => {
        filters.from = null; filters.to = null; limit = DEFAULT_LIMIT; clearHashQuery(); repaint();
        (document.getElementById('pick-cat') ?? document.getElementById('pick-acc'))?.focus({ preventScroll: true });
      },
    }, icon('close', { size: 16 })));
}

function results(store, today, repaint) {
  const vm = transactionsViewModel(store.state, { ...filters }, today, limit);
  if (vm.isEmpty) return [emptyState(store)];
  const summary = h('p', { class: 'txn-summary', 'aria-live': 'polite' },
    vm.total === 0 ? 'No matches' : `${plural(vm.summary.count, 'entry', 'entries')}, net `,
    vm.total > 0 && h('span', { class: ['money', vm.summary.net < 0 ? 'tone-spend' : vm.summary.net > 0 ? 'tone-income' : ''] },
      `${vm.summary.net > 0 ? '+' : ''}${formatMoney(vm.summary.net, vm.currency).replace('-', '−')}`),
    vm.total > 0 && !filters.accountId && vm.groups.some((g) => g.rows.some((r) => r.kind === 'transfer'))
      && h('span', { class: 'muted' }, ' (transfers between your accounts don’t count)'));
  if (vm.total === 0) {
    return [summary, h('div', { class: 'txn-none' },
      h('p', null, filters.categoryId && !findAny(store.state.settings, filters.categoryId)
        ? 'Unknown category: this link points to a category that doesn’t exist (it may have been removed).'
        : 'Nothing matches these filters.'),
      h('button', {
        type: 'button', class: 'btn',
        onClick: () => { filters = fresh(); limit = DEFAULT_LIMIT; clearHashQuery(); const s = document.getElementById('txn-search'); if (s) s.value = ''; repaint(); },
      }, 'Clear search and filters'))];
  }
  const cur = vm.currency;
  return [
    summary,
    ...vm.groups.map((g) => h('section', { class: 'txn-day', 'aria-label': g.label },
      h('h2', { class: 'txn-day-head' }, g.label),
      h('ul', { class: 'txn-list panel' }, g.rows.map((r) => row(store, r, cur))))),
    vm.hasMore && h('button', {
      type: 'button', class: 'btn show-more',
      onClick: (e) => {
        const n = vm.shown;
        limit += DEFAULT_LIMIT;
        repaint();
        // Keep the keyboard in place: focus the first newly shown row.
        document.querySelectorAll('.txn-row')[n]?.focus();
        e.preventDefault();
      },
    }, `Show more (${vm.total - vm.shown} older)`),
  ];
}

function row(store, r, cur) {
  const entry = () => store.state.entries.find((e) => e.id === r.id);
  const edit = () => { const e = entry(); if (e) openAddEntry(store, { editEntry: e }); };
  const label = `${r.title}, ${r.amountDisplay}, ${r.subtitle}${r.note ? `, ${r.note}` : ''}`;
  const showConverted = r.currency !== cur;
  return h('li', { class: 'txn-item', dataset: { motion: `txn-${r.id}` } },
    h('button', { type: 'button', class: 'txn-row', 'aria-haspopup': 'dialog', 'aria-label': `Edit ${label}`, onClick: edit },
      h('span', { class: ['txn-icon', `is-${r.tone}`], 'aria-hidden': 'true' },
        r.icon ?? icon(r.title.startsWith('Pay bill') ? 'card' : 'transfer', { size: 20 })),
      h('span', { class: 'txn-text' },
        h('span', { class: 'txn-title' }, r.title),
        h('span', { class: 'txn-sub' }, r.subtitle),
        r.note && h('span', { class: 'txn-note' }, r.note)),
      h('span', { class: 'txn-amounts' },
        h('span', { class: ['txn-amt', 'money', `tone-${r.tone}`] }, r.amountDisplay),
        r.toAmountDisplay && h('span', { class: 'txn-conv money' }, `→ ${r.toAmountDisplay}`),
        !r.toAmountDisplay && showConverted && h('span', { class: 'txn-conv money' }, `≈ ${formatMoney(Math.abs(r.converted), cur)}`))),
    h('button', {
      type: 'button', class: 'icon-btn txn-more', 'aria-haspopup': 'dialog', 'aria-label': `More actions for ${r.title}, ${r.amountDisplay}`,
      onClick: () => rowMenu(store, r, edit, entry),
    }, icon('more')));
}

function rowMenu(store, r, edit, entry) {
  const opener = document.activeElement;
  const close = openSheet(h('ul', { class: 'more-list' },
    h('li', null, h('button', { type: 'button', class: 'more-link menu-btn', autofocus: true, onClick: () => { close(); edit(); } },
      icon('edit'), h('span', null, 'Edit entry'))),
    h('li', null, h('button', {
      type: 'button', class: 'more-link menu-btn is-danger',
      onClick: () => { const e = entry(); close(); if (e) deleteEntryWithUndo(store, e, { returnTo: opener, focusAction: true }); },
    }, icon('trash'), h('span', null, 'Delete entry')))),
  { title: `${r.title}, ${r.amountDisplay}` });
}

function optionSheet(title, options, current, onPick) {
  const close = openSheet(h('ul', { class: 'more-list option-list' }, options.map((o) => h('li', null,
    h('button', {
      type: 'button', class: 'more-link menu-btn', 'aria-pressed': String(o.value === current), autofocus: o.value === current,
      onClick: () => { close(); onPick(o.value); },
    }, o.icon != null && h('span', { class: 'opt-icon', 'aria-hidden': 'true' }, o.icon), h('span', null, o.label),
    o.value === current && icon('check', { size: 20 }))))), { title });
}

function pickCategory(settings, repaint) {
  // Hidden categories stay filterable: existing entries still use them.
  const all = (kind) => categoriesFor(settings, kind, { includeHidden: true });
  const list = filters.kind === 'income' ? all('income') : filters.kind === 'spend' ? all('spend')
    : [...all('spend'), ...all('income').filter((c) => c.id !== 'other')];
  optionSheet('Category', [{ value: null, label: 'All categories' }, ...list.map((c) => ({ value: c.id, label: `${c.label}${c.hidden ? ' (hidden)' : ''}`, icon: c.icon }))],
    filters.categoryId, (v) => { filters.categoryId = v; limit = DEFAULT_LIMIT; clearHashQuery(); repaint(); setTimeout(() => document.getElementById('pick-cat')?.focus(), 220); });
}

function pickAccount(store, repaint) {
  const accs = store.state.accounts.filter((a) => !a.deletedAt).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  optionSheet('Account', [{ value: null, label: 'All accounts' }, ...accs.map((a) => ({ value: a.id, label: `${a.name}${a.hidden ? ' (hidden)' : ''}`, icon: a.currency === 'INR' ? '₹' : '£' }))],
    filters.accountId, (v) => { filters.accountId = v; limit = DEFAULT_LIMIT; clearHashQuery(); repaint(); setTimeout(() => document.getElementById('pick-acc')?.focus(), 220); });
}

function emptyState(store) {
  const hasAccounts = store.state.accounts.some((a) => !a.deletedAt);
  return h('section', { class: 'acc-empty' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon('activity', { size: 28 })),
    h('h2', { class: 'empty-title' }, 'No activity yet'),
    h('p', { class: 'empty-lede' }, hasAccounts
      ? 'Spending, income and transfers you add show up here, newest first.'
      : 'Add an account first, then record what you spend and earn.'),
    h('div', { class: 'empty-actions' },
      hasAccounts
        ? h('a', { class: 'btn btn-primary', href: '#/add' }, icon('plus', { size: 20 }), 'Add an entry')
        : h('a', { class: 'btn btn-primary', href: '#/accounts' }, 'Add an account')));
}
