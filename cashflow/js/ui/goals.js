// Goals screen (#/goals). DOM only: figures come from goalsViewModel (goals-vm.js); the add/edit form
// lives in a sheet (goal-sheet.js).
import { h, icon } from './dom.js';
import { goalsViewModel } from './goals-vm.js';
import { openGoalSheet } from './goal-sheet.js';
import { ring } from './home.js';
import { formatMoney } from '../format.js';

const fmt = (iso, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T00:00:00Z`));
const longDate = (iso) => fmt(iso, { day: 'numeric', month: 'short', year: 'numeric' });
const STATUS_ICON = { reached: 'check', 'on-track': 'check', behind: 'alert', overdue: 'alert', 'no-deadline': 'trend', 'not-started': 'info' };
const expanded = new Set(); // goal ids whose Details are open; survives re-renders from store updates

export function render(ctx) {
  const { store, today } = ctx;
  const vm = goalsViewModel(store.state, today);
  const add = () => openGoalSheet(store);
  const head = h('header', { class: 'page-head' },
    h('div', { class: 'page-title' }, h('h1', null, 'Goals')),
    !vm.isEmpty && h('button', { type: 'button', class: 'btn btn-primary', 'aria-haspopup': 'dialog', onClick: add },
      icon('plus', { size: 20 }), 'Add goal'));
  if (vm.isEmpty) return h('div', { class: 'goals' }, head, emptyState(vm, add));
  return h('div', { class: 'goals' },
    head,
    h('ul', { class: 'goal-list' }, vm.goals.map((g) => card(g, store))),
    h('p', { class: 'ins-foot' }, 'Saved is what’s in each goal’s accounts today, converted to the goal’s currency at today’s rate. '
      + 'The pace is how much those accounts grew over the last three months.'));
}

function card(g, store) {
  const titleId = `goal-${g.id}`;
  const moreId = `goal-more-${g.id}`;
  const overdue = g.status === 'overdue';
  // The two most useful facts stay visible; the rest sit behind Details so cards stay short on phones.
  const facts = [
    overdue && ['Still to save', formatMoney(g.remaining, g.currency)],
    !overdue && g.monthlyNeeded > 0 && ['Needed a month', formatMoney(g.monthlyNeeded, g.currency)],
    ['Deadline', g.targetDate ? longDate(g.targetDate) : 'None set'],
    !overdue && ['Left to save', formatMoney(g.remaining, g.currency)],
    ['Recent pace', g.monthlyRate > 0 ? `${formatMoney(g.monthlyRate, g.currency)} a month` : 'Not growing yet'],
    ['Counts', g.accountNames.length ? g.accountNames.join(', ') : 'No accounts linked'],
  ].filter(Boolean);
  const factList = (rows, attrs) => h('dl', { class: 'facts goal-facts', ...attrs },
    rows.map(([k, v]) => h('div', { class: 'fact' }, h('dt', null, k), h('dd', null, v))));
  const open = expanded.has(g.id);
  const more = factList(facts.slice(2), { id: moreId, class: 'facts goal-facts goal-more', hidden: !open });
  const toggle = h('button', {
    type: 'button', class: 'btn btn-small goal-details', 'aria-expanded': String(open), 'aria-controls': moreId,
    onClick: (ev) => {
      const now = !expanded.has(g.id);
      if (now) expanded.add(g.id); else expanded.delete(g.id);
      more.hidden = !now;
      ev.currentTarget.setAttribute('aria-expanded', String(now));
    },
  }, icon('chevron', { size: 18 }), 'Details');
  return h('li', { dataset: { motion: `goal-${g.id}` }, class: ['goal-card', 'panel', `is-${g.status}`], 'aria-labelledby': titleId },
    h('div', { class: 'goal-top' },
      ring(g.pct),
      h('div', { class: 'goal-text' },
        h('h2', { id: titleId }, g.name),
        h('p', { class: 'goal-amounts money' }, `${formatMoney(g.saved, g.currency)} of ${formatMoney(g.targetAmount, g.currency)}`,
          h('span', { class: 'visually-hidden' }, `, ${g.pct}% saved`)),
        h('p', { class: ['goal-status', g.tone] }, icon(STATUS_ICON[g.status] ?? 'info', { size: 16 }), h('span', null, g.statusText)))),
    factList(facts.slice(0, 2)),
    more,
    h('div', { class: 'goal-actions' },
      toggle,
      h('button', {
        type: 'button', class: 'btn btn-small', 'aria-haspopup': 'dialog', 'aria-label': `Edit ${g.name}`,
        onClick: () => { const rec = store.state.goals.find((x) => x.id === g.id); if (rec) openGoalSheet(store, rec); },
      }, icon('edit', { size: 18 }), 'Edit')));
}

function emptyState(vm, add) {
  const ready = vm.eligibleAccounts.length > 0;
  return h('section', { class: 'acc-empty', 'aria-labelledby': 'goals-empty' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon('goals', { size: 28 })),
    h('h2', { id: 'goals-empty', class: 'empty-title' }, 'No goals yet'),
    h('p', { class: 'empty-lede' }, 'Save towards something: a visa fee, a move fund, a deposit. Link the accounts that hold the money and Cashflow tracks your progress and pace.'),
    h('div', { class: 'empty-actions' }, ready
      ? h('button', { type: 'button', class: 'btn btn-primary', 'aria-haspopup': 'dialog', onClick: add }, icon('plus', { size: 20 }), 'Add a goal')
      : h('a', { class: 'btn btn-primary', href: '#/accounts' }, 'Add a savings account first')));
}
