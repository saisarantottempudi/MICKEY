import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insightsViewModel, periodRange, PERIODS, TOP_N } from '../js/ui/insights-vm.js';
import { demoData } from '../js/seed-demo.js';

const TODAY = '2027-01-20';
const rates = { GBP_INR: 100, asOf: TODAY, source: 'api', stale: false };
const accounts = [
  { id: 'uk', name: 'UK', type: 'current', currency: 'GBP', openingBalance: 0 },
  { id: 'in', name: 'IN', type: 'savings', currency: 'INR', openingBalance: 0 },
  { id: 'card', name: 'Card', type: 'credit_card', currency: 'GBP', openingBalance: 0 },
];
let n = 0;
const S = (date, categoryId, amount, o = {}) => ({ id: `s${++n}`, kind: 'spend', date, accountId: 'uk', currency: 'GBP', amount, categoryId, ...o });
const I = (date, amount, o = {}) => ({ id: `i${++n}`, kind: 'income', date, accountId: 'uk', currency: 'GBP', amount, categoryId: 'salary', ...o });
const state = (entries, settings = {}) => ({ accounts, entries, rules: [], goals: [], settings: { displayCurrency: 'GBP', rates, ...settings } });

const isFiniteDeep = (v) => (typeof v === 'number' ? Number.isFinite(v)
  : Array.isArray(v) ? v.every(isFiniteDeep) : v && typeof v === 'object' ? Object.values(v).every(isFiniteDeep) : true);

test('period ranges', () => {
  assert.deepEqual(periodRange('this-month', TODAY), { from: '2027-01-01', to: '2027-01-20' });
  assert.deepEqual(periodRange('last-month', TODAY), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(periodRange('last-3-months', TODAY), { from: '2026-11-01', to: '2027-01-20' });
  assert.deepEqual(periodRange('last-12-months', TODAY), { from: '2026-02-01', to: '2027-01-20' });
  assert.deepEqual(periodRange('nonsense', TODAY), periodRange('this-month', TODAY));
  assert.deepEqual(PERIODS.map((p) => p.id), ['this-month', 'last-month', 'last-3-months', 'last-12-months']);
});

test('empty range: total 0, byCategory [], isEmpty, no NaN', () => {
  const vm = insightsViewModel(state([S('2026-06-01', 'groceries', 500)]), { period: 'this-month' }, TODAY);
  assert.equal(vm.total, 0);
  assert.deepEqual(vm.byCategory, []);
  assert.equal(vm.isEmpty, true);
  assert.equal(vm.savingsRate, null);
  assert.ok(isFiniteDeep(vm));
  const blank = insightsViewModel({ accounts: [], entries: [], settings: {} }, { period: 'last-12-months' }, TODAY);
  assert.equal(blank.total, 0);
  assert.equal(blank.hasEntries, false);
  assert.ok(isFiniteDeep(blank));
});

test('only spend entries dated <= today count; transfers, income, future and deleted excluded', () => {
  const entries = [
    S('2027-01-05', 'groceries', 1000),
    S('2027-01-25', 'groceries', 99999), // future
    S('2027-01-06', 'groceries', 5000, { deletedAt: 'x' }),
    { id: 't', kind: 'transfer', date: '2027-01-07', accountId: 'uk', toAccountId: 'card', amount: 20000, currency: 'GBP' },
    I('2027-01-01', 300000),
  ];
  const vm = insightsViewModel(state(entries), { period: 'this-month' }, TODAY);
  assert.equal(vm.total, 1000);
  assert.deepEqual(vm.byCategory.map((c) => [c.categoryId, c.amount]), [['groceries', 1000]]);
});

test('INR and GBP aggregate in the display currency at current rates', () => {
  const entries = [S('2027-01-05', 'groceries', 1000), S('2027-01-06', 'groceries', 50000, { accountId: 'in', currency: 'INR' })];
  const gbp = insightsViewModel(state(entries), { period: 'this-month' }, TODAY);
  assert.equal(gbp.total, 1500);
  assert.equal(gbp.currency, 'GBP');
  const inr = insightsViewModel(state(entries, { displayCurrency: 'INR' }), { period: 'this-month' }, TODAY);
  assert.equal(inr.total, 150000);
  assert.equal(inr.currency, 'INR');
});

test('sorted desc, percentages sum to 100, top-N plus a rollup row', () => {
  const cats = ['groceries', 'transport', 'health', 'shopping', 'travel', 'gifts', 'takeout', 'education', 'donation'];
  const entries = cats.map((c, i) => S('2027-01-03', c, (i + 1) * 333));
  const vm = insightsViewModel(state(entries), { period: 'this-month' }, TODAY);
  const amounts = vm.allCategories.map((c) => c.amount);
  assert.deepEqual(amounts, [...amounts].sort((a, b) => b - a));
  assert.deepEqual(vm.byCategory.slice(0, TOP_N).map((c) => c.amount), amounts.slice(0, TOP_N)); // rollup always last
  assert.equal(vm.byCategory.length, TOP_N + 1);
  const roll = vm.byCategory.at(-1);
  assert.equal(roll.isRollup, true);
  assert.equal(roll.categoryId, null);
  assert.equal(roll.count, cats.length - TOP_N);
  assert.equal(vm.byCategory.reduce((s, c) => s + c.amount, 0), vm.total);
  assert.equal(vm.byCategory.reduce((s, c) => s + c.pct, 0), 100);
  assert.equal(vm.allCategories.length, cats.length); // full list for the table
  assert.equal(vm.allCategories.reduce((s, c) => s + c.pct, 0), 100);
});

test('no rollup when there are TOP_N + 1 categories or fewer (a rollup of one is pointless)', () => {
  const cats = ['groceries', 'transport', 'health', 'shopping', 'travel', 'gifts', 'takeout'].slice(0, TOP_N + 1);
  const vm = insightsViewModel(state(cats.map((c) => S('2027-01-03', c, 100))), { period: 'this-month' }, TODAY);
  assert.ok(vm.byCategory.every((c) => !c.isRollup));
  assert.equal(vm.byCategory.length, cats.length);
});

test('hidden and custom categories count with their live label', () => {
  const settings = {
    categories: { custom: [{ id: 'custom-pets', label: 'Pets', icon: '★' }], labels: { 'spend:takeout': 'Eating out' }, hidden: ['spend:takeout'] },
  };
  const entries = [S('2027-01-03', 'takeout', 700), S('2027-01-04', 'custom-pets', 300), S('2027-01-04', undefined, 100)];
  const vm = insightsViewModel(state(entries, settings), { period: 'this-month' }, TODAY);
  assert.equal(vm.total, 1100);
  assert.deepEqual(vm.byCategory.map((c) => c.label), ['Eating out', 'Pets', 'Other']);
});

test('month-over-month change: same days in the previous period, words not colour', () => {
  const entries = [
    S('2027-01-05', 'groceries', 1500), S('2026-12-05', 'groceries', 1000),
    S('2027-01-05', 'transport', 500), S('2026-12-10', 'transport', 1000),
    S('2026-12-25', 'transport', 9999), // after Dec 20: outside the comparison window
    S('2027-01-05', 'health', 200),
  ];
  const vm = insightsViewModel(state(entries), { period: 'this-month' }, TODAY);
  const by = Object.fromEntries(vm.byCategory.map((c) => [c.categoryId, c.change]));
  assert.deepEqual(vm.previous, { from: '2026-12-01', to: '2026-12-20' });
  assert.deepEqual(by.groceries, { dir: 'up', pct: 50, previous: 1000, text: '▲ up 50%' });
  assert.deepEqual(by.transport, { dir: 'down', pct: 50, previous: 1000, text: '▼ down 50%' });
  assert.deepEqual(by.health, { dir: 'new', pct: null, previous: 0, text: 'New this period' });
  const flat = insightsViewModel(state([S('2027-01-05', 'gifts', 100), S('2026-12-05', 'gifts', 100)]), { period: 'this-month' }, TODAY);
  assert.equal(flat.byCategory[0].change.text, '■ no change');
});

test('income vs spend per month with net, at least 6 months ending at the period end', () => {
  const entries = [I('2027-01-01', 300000), S('2027-01-05', 'groceries', 1000), I('2026-12-01', 200000), S('2026-12-05', 'groceries', 250000)];
  const vm = insightsViewModel(state(entries), { period: 'this-month' }, TODAY);
  assert.equal(vm.monthly.length, 6);
  assert.deepEqual(vm.monthly.map((m) => m.month), ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01']);
  assert.deepEqual(vm.monthly.at(-1), { month: '2027-01', label: 'Jan', income: 300000, spend: 1000, net: 299000 });
  assert.equal(vm.monthly.at(-2).net, -50000);
  const year = insightsViewModel(state(entries), { period: 'last-12-months' }, TODAY);
  assert.equal(year.monthly.length, 12);
  assert.deepEqual(year.monthlyTrend.at(-1), { month: '2027-01', amount: 1000 });
});

test('savings rate over the period; null without income', () => {
  const vm = insightsViewModel(state([I('2027-01-01', 200000), S('2027-01-05', 'groceries', 50000)]), { period: 'this-month' }, TODAY);
  assert.equal(vm.income, 200000);
  assert.equal(vm.savingsRate, 75);
  const neg = insightsViewModel(state([I('2027-01-01', 1000), S('2027-01-05', 'groceries', 3000)]), { period: 'this-month' }, TODAY);
  assert.equal(neg.savingsRate, -200);
});

test('biggest five spends, largest first in display currency', () => {
  const entries = [10, 70, 20, 60, 30, 50].map((a, i) => S(`2027-01-0${i + 1}`, 'shopping', a * 100, { note: `n${a}` }));
  entries.push(S('2027-01-09', 'family-support', 8000000, { accountId: 'in', currency: 'INR' })); // ₹80,000 = £800
  const vm = insightsViewModel(state(entries), { period: 'this-month' }, TODAY);
  assert.deepEqual(vm.biggest.map((b) => b.amount), [80000, 7000, 6000, 5000, 3000]);
  assert.equal(vm.biggest[0].label, 'Family Support');
  assert.equal(vm.biggest[0].accountName, 'IN');
  assert.equal(vm.biggest[0].originalCurrency, 'INR');
});

test('explicit {from, to} range works and is clamped to today', () => {
  const vm = insightsViewModel(state([S('2027-01-05', 'groceries', 100), S('2027-01-25', 'groceries', 999)]), { from: '2027-01-01', to: '2027-01-31' }, TODAY);
  assert.equal(vm.total, 100);
  assert.equal(vm.range.to, '2027-01-31');
});

test('demo data renders every period without NaN', () => {
  const d = demoData(TODAY);
  for (const p of PERIODS) {
    const vm = insightsViewModel({ ...d, settings: { displayCurrency: 'INR', rates } }, { period: p.id }, TODAY);
    assert.ok(isFiniteDeep(vm), p.id);
    assert.ok(vm.total > 0, p.id);
  }
});

test('chart helpers: niceMax steps to 1/2/5 x 10^n; compact labels keep fractions; empty months flagged', async () => {
  const { niceMax, compactMoney, hasMonthlyData } = await import('../js/ui/insights-chart.js');
  assert.equal(niceMax(0), 100);
  assert.equal(niceMax(-5), 100);
  assert.equal(niceMax(130), 200);
  assert.equal(niceMax(250000), 500000);
  assert.equal(niceMax(500000), 500000);
  assert.equal(compactMoney(50, 'GBP'), '£0.5');
  assert.equal(compactMoney(250000, 'GBP'), '£2.5K');
  assert.equal(hasMonthlyData([{ income: 0, spend: 0 }, { income: 0, spend: 0 }]), false);
  assert.equal(hasMonthlyData([{ income: 0, spend: 0 }, { income: 1, spend: 0 }]), true);
});

test('chartSummary: names the spending peak, or says no spending and describes income instead', async () => {
  const { chartSummary } = await import('../js/ui/insights-chart.js');
  const m = (month, income, spend) => ({ month, income, spend });
  const busy = chartSummary([m('2026-11', 100000, 20000), m('2026-12', 100000, 50000)], 'GBP');
  assert.match(busy, /Highest spending £500\.00 in December 2026/);
  const idle = chartSummary([m('2026-11', 0, 0), m('2026-12', 250000, 0)], 'GBP');
  assert.doesNotMatch(idle, /Highest spending/);
  assert.match(idle, /No spending in these months/);
  assert.match(idle, /Highest income £2,500\.00 in December 2026/);
});
