// Insights screen (#/insights). DOM only: every figure comes from insightsViewModel (insights-vm.js).
// Period choice and "show all categories" live in module scope so they survive store re-renders.
import { h, icon, money, chips } from './dom.js';
import { insightsViewModel, PERIODS } from './insights-vm.js';
import { monthChart, hasMonthlyData } from './insights-chart.js';
import { openAddEntry } from './add-entry.js';
import { formatMoney } from '../format.js';
import { FALLBACK_RATES } from '../fx.js';

let period = 'this-month';
let showAll = false;

const fmt = (iso, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T00:00:00Z`));
const dayMonth = (iso) => fmt(iso, { day: 'numeric', month: 'short' });
const rangeText = (r) => (r.from.slice(0, 7) === r.to.slice(0, 7)
  ? `${fmt(r.from, { day: 'numeric' })}–${dayMonth(r.to)}`
  : `${dayMonth(r.from)} – ${dayMonth(r.to)}`);
const SHORT = { 'this-month': 'This month', 'last-month': 'Last month', 'last-3-months': '3 months', 'last-12-months': '12 months' };

export function render(ctx) {
  const { store, today } = ctx;
  const vm = insightsViewModel(store.state, { period }, today);
  const cur = vm.currency;
  const label = PERIODS.find((p) => p.id === vm.period).label;

  const picker = chips({
    label: 'Period', value: period, className: 'seg-track seg-4 period-chips',
    options: PERIODS.map((p) => ({ value: p.id, label: SHORT[p.id], ariaLabel: p.label })),
    onChange: (v) => { period = v; showAll = false; rerender(ctx); },
  });
  const head = h('header', { class: 'page-head' }, h('div', { class: 'page-title' }, h('h1', null, 'Insights')));

  if (!vm.hasEntries) return h('div', { class: 'insights' }, head, emptyAll(store));

  const to = vm.range.to < today ? vm.range.to : today;
  return h('div', { class: 'insights' },
    head,
    picker,
    summary(vm, cur, label, today),
    h('div', { class: 'ins-grid' },
      h('div', { class: 'ins-col' },
        vm.isEmpty ? emptyPeriod(label) : categories(vm, cur, { from: vm.range.from, to }, ctx)),
      h('div', { class: 'ins-col' },
        months(vm, cur),
        !vm.isEmpty && biggest(vm, cur, store))),
    footnote(store, cur));
}

// Local state change: swap <main>'s content without a store write; keep focus on the chosen period.
function rerender(ctx) {
  const main = document.getElementById('main');
  if (!main) return;
  main.replaceChildren(render(ctx));
  main.querySelector('.period-chips [aria-checked="true"]')?.focus({ preventScroll: true });
}

function summary(vm, cur, label, today) {
  const end = vm.range.to < today ? vm.range.to : today;
  const rate = vm.savingsRate;
  return h('section', { class: 'ins-summary hero-card', 'aria-labelledby': 'ins-spent' },
    h('p', { id: 'ins-spent', class: 'label' }, `Spent, ${label.toLowerCase()}`),
    h('p', { class: 'ins-figure' }, money(vm.total, cur)),
    h('p', { class: 'ins-range' }, rangeText({ from: vm.range.from, to: end })),
    h('dl', { class: 'ins-stats' },
      h('div', null, h('dt', null, 'Income'), h('dd', { class: 'money' }, formatMoney(vm.income, cur))),
      h('div', null, h('dt', null, 'Net'),
        h('dd', { class: 'money' }, `${vm.income - vm.total > 0 ? '+' : ''}${formatMoney(vm.income - vm.total, cur).replace('-', '−')}`)),
      h('div', null, h('dt', null, 'Saved'),
        h('dd', null, rate == null ? h('span', { class: 'muted' }, 'No income') : `${String(rate).replace('-', '−')}% of income`))));
}

function categories(vm, cur, range, ctx) {
  const rows = showAll ? vm.allCategories : vm.byCategory;
  const max = Math.max(1, ...rows.filter((c) => !c.isRollup).map((c) => c.amount));
  const prev = rangeText(vm.previous);
  const link = (id) => `#/transactions?category=${encodeURIComponent(id)}&from=${range.from}&to=${range.to}`;
  return h('section', { class: 'ins-section', 'aria-labelledby': 'ins-cat-title' },
    h('div', { class: 'section-head' },
      h('h2', { id: 'ins-cat-title' }, 'Where it went'),
      h('p', { class: 'section-meta' }, `vs ${prev}`)),
    h('ol', { class: 'cat-bars panel' }, rows.map((c) => {
      if (c.isRollup) {
        return h('li', { class: 'cat-bar-item' },
          h('button', {
            type: 'button', class: 'cat-bar is-rollup', 'aria-expanded': 'false',
            onClick: () => { showAll = true; rerender(ctx); document.querySelector('.cat-bar-item:nth-child(7) .cat-bar')?.focus(); },
          },
          h('span', { class: 'cat-ico', 'aria-hidden': 'true' }, icon('more', { size: 20 })),
          h('span', { class: 'cat-main' },
            h('span', { class: 'cat-line' }, h('span', { class: 'cat-name' }, c.label), h('span', { class: 'cat-amt money' }, formatMoney(c.amount, cur))),
            h('span', { class: 'cat-sub' }, h('span', null, `${c.pct}% of spending`), h('span', { class: 'cat-show' }, 'Show all'))),
          ));
      }
      const width = `${Math.max(2, (c.amount / max) * 100)}%`;
      return h('li', { class: 'cat-bar-item' },
        h('a', {
          class: 'cat-bar', href: link(c.categoryId),
          'aria-label': `${c.label}${c.hidden ? ' (hidden category)' : ''}: ${formatMoney(c.amount, cur)}, ${c.pct}% of spending, ${changeWords(c.change, prev)}. Show entries`,
        },
        h('span', { class: 'cat-ico', 'aria-hidden': 'true' }, c.icon),
        h('span', { class: 'cat-main', 'aria-hidden': 'true' },
          h('span', { class: 'cat-line' },
            h('span', { class: 'cat-name' }, c.label, c.hidden && h('span', { class: 'tag' }, 'Hidden')),
            h('span', { class: 'cat-amt money' }, formatMoney(c.amount, cur))),
          h('span', { class: 'cat-track' }, h('span', { class: 'cat-fill', style: { width } })),
          h('span', { class: 'cat-sub' },
            h('span', { class: 'money' }, `${c.pct}%`),
            h('span', { class: ['cat-change', `is-${c.change.dir}`] }, c.change.text))),
        h('span', { class: 'cat-chev', 'aria-hidden': 'true' }, icon('chevron', { size: 18 }))));
    })),
    showAll && vm.allCategories.length > vm.byCategory.length && h('button', {
      type: 'button', class: 'btn-link ins-less', onClick: () => { showAll = false; rerender(ctx); },
    }, 'Show top categories only'));
}

function changeWords(ch, prev) {
  if (ch.dir === 'new') return `none spent ${prev}`;
  if (ch.dir === 'same') return `no change from ${prev}`;
  return `${ch.dir} ${ch.pct}% from ${prev}`;
}

function months(vm, cur) {
  const last = vm.monthly.at(-1);
  return h('section', { class: 'ins-section', 'aria-labelledby': 'ins-month-title' },
    h('div', { class: 'section-head' },
      h('h2', { id: 'ins-month-title' }, 'Income and spending'),
      h('p', { class: 'section-meta' }, `${vm.monthly.length} months`)),
    !hasMonthlyData(vm.monthly)
      ? h('p', { class: 'panel muted panel-empty month-none' }, `No income or spending recorded from ${fmt(`${vm.monthly[0].month}-01`, { month: 'long' })} to ${fmt(`${last.month}-01`, { month: 'long', year: 'numeric' })}.`)
      : h('div', { class: 'panel month-panel' },
      monthChart(vm.monthly, cur),
      h('ul', { class: 'month-legend' },
        h('li', null, h('span', { class: 'swatch is-in', 'aria-hidden': 'true' }), 'In'),
        h('li', null, h('span', { class: 'swatch is-out', 'aria-hidden': 'true' }), 'Out'),
        h('li', { class: 'legend-net' }, `${last.label}: net `, h('span', { class: 'money' }, signed(last.net, cur)))),
      h('details', { class: 'month-table' },
        h('summary', null, 'Show as a table'),
        h('table', null,
          h('caption', { class: 'visually-hidden' }, `Income and spending per month, ${cur}`),
          h('thead', null, h('tr', null, ['Month', 'In', 'Out', 'Net'].map((t, i) => h('th', { scope: 'col', class: i ? 'num' : null }, t)))),
          h('tbody', null, vm.monthly.map((m) => h('tr', null,
            h('th', { scope: 'row' }, fmt(`${m.month}-01`, { month: 'short', year: 'numeric' })),
            h('td', { class: 'num money' }, formatMoney(m.income, cur)),
            h('td', { class: 'num money' }, formatMoney(m.spend, cur)),
            h('td', { class: 'num money' }, signed(m.net, cur)))))))));
}

const signed = (n, cur) => `${n > 0 ? '+' : ''}${formatMoney(n, cur).replace('-', '−')}`;

function biggest(vm, cur, store) {
  return h('section', { class: 'ins-section', 'aria-labelledby': 'ins-big-title' },
    h('div', { class: 'section-head' }, h('h2', { id: 'ins-big-title' }, 'Biggest spends')),
    h('ol', { class: 'txn-list panel big-list' }, vm.biggest.map((b) => h('li', { class: 'txn-item' },
      h('button', {
        type: 'button', class: 'txn-row', 'aria-haspopup': 'dialog',
        'aria-label': `Edit ${b.label}, ${formatMoney(b.originalAmount, b.originalCurrency)}, ${dayMonth(b.date)}, ${b.accountName}${b.note ? `, ${b.note}` : ''}`,
        onClick: () => { const e = store.state.entries.find((x) => x.id === b.id); if (e) openAddEntry(store, { editEntry: e }); },
      },
      h('span', { class: 'txn-icon', 'aria-hidden': 'true' }, b.icon),
      h('span', { class: 'txn-text' },
        h('span', { class: 'txn-title' }, b.label),
        h('span', { class: 'txn-sub' }, `${dayMonth(b.date)}, ${b.accountName}`),
        b.note && h('span', { class: 'txn-note' }, b.note)),
      h('span', { class: 'txn-amounts' },
        h('span', { class: 'txn-amt money' }, formatMoney(b.originalAmount, b.originalCurrency)),
        b.originalCurrency !== cur && h('span', { class: 'txn-conv money' }, `≈ ${formatMoney(b.amount, cur)}`)))))));
}

function footnote(store, cur) {
  const rates = store.state.settings.rates ?? FALLBACK_RATES;
  const rate = formatMoney(Math.round((Number.isFinite(rates.GBP_INR) && rates.GBP_INR > 0 ? rates.GBP_INR : FALLBACK_RATES.GBP_INR) * 100), 'INR');
  return h('p', { class: 'ins-foot' },
    `Totals are in ${cur === 'INR' ? 'rupees' : 'pounds'}. Amounts in the other currency are converted at today’s rate (£1 = ${rate}), not the rate on the day they were spent. `
    + 'Card bill payments and transfers between your accounts aren’t spending, so they’re left out.');
}

function emptyPeriod(label) {
  return h('section', { class: 'ins-section ins-none panel' },
    h('h2', null, 'No spending'),
    h('p', { class: 'muted' }, `Nothing was spent ${label.toLowerCase()}. Try a longer period above, or add what you’ve spent.`),
    h('a', { class: 'btn', href: '#/add' }, icon('plus', { size: 20 }), 'Add spending'));
}

function emptyAll(store) {
  const hasAccounts = store.state.accounts.length > 0;
  return h('section', { class: 'acc-empty' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon('insights', { size: 28 })),
    h('h2', { class: 'empty-title' }, 'Nothing to look at yet'),
    h('p', { class: 'empty-lede' }, 'Once you record spending and income, this shows where your money goes each month and how much you keep.'),
    h('div', { class: 'empty-actions' }, hasAccounts
      ? h('a', { class: 'btn btn-primary', href: '#/add' }, icon('plus', { size: 20 }), 'Add an entry')
      : h('a', { class: 'btn btn-primary', href: '#/accounts' }, 'Add an account')));
}
