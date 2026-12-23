import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalsViewModel, goalFromForm, monthsUntil, GOAL_NAME_MAX, eligibleAccounts } from '../js/ui/goals-vm.js';
import { demoData } from '../js/seed-demo.js';

const TODAY = '2027-01-10';
const rates = { GBP_INR: 100, asOf: TODAY, source: 'api', stale: false };
const accounts = [
  { id: 'pot', name: 'Pot', type: 'pot', currency: 'GBP', openingBalance: 100000 },
  { id: 'sb', name: 'India SB', type: 'savings', currency: 'INR', openingBalance: 1000000 },
  { id: 'card', name: 'Card', type: 'credit_card', currency: 'GBP', openingBalance: 0 },
  { id: 'old', name: 'Old', type: 'savings', currency: 'GBP', openingBalance: 0, deletedAt: 'x' },
];
const G = (o) => ({ id: 'g', name: 'Move', targetAmount: 400000, currency: 'GBP', targetDate: '2027-07-10', accountIds: ['pot'], ...o });
const inc = (amount, date) => ({ id: `e${date}`, kind: 'income', accountId: 'pot', amount, currency: 'GBP', date });
const state = (goals, entries = []) => ({ accounts, entries, rules: [], goals, settings: { displayCurrency: 'GBP', rates } });

test('monthsUntil: whole months, at least 1', () => {
  assert.equal(monthsUntil('2027-01-10', '2027-07-10'), 6);
  assert.equal(monthsUntil('2027-01-10', '2027-07-09'), 5);
  assert.equal(monthsUntil('2027-01-10', '2027-01-20'), 1);
  assert.equal(monthsUntil('2027-01-10', '2026-12-01'), 1);
});

test('behind: monthly amount needed to make the deadline', () => {
  const vm = goalsViewModel(state([G()], [inc(3000, '2026-12-01')]), TODAY);
  const g = vm.goals[0];
  assert.equal(g.saved, 103000);
  assert.equal(g.remaining, 297000);
  assert.equal(g.status, 'behind');
  assert.equal(g.monthsLeft, 6);
  assert.equal(g.monthlyNeeded, 49500);
  assert.match(g.statusText, /£495\.00 a month/);
  assert.deepEqual(g.accountNames, ['Pot']);
});

test('on track, reached, overdue, no deadline, not started', () => {
  const fast = goalsViewModel(state([G()], [inc(240000, '2026-12-01')]), TODAY).goals[0];
  assert.equal(fast.status, 'on-track');
  assert.ok(fast.monthlyNeeded > 0);
  const done = goalsViewModel(state([G({ targetAmount: 50000 })]), TODAY).goals[0];
  assert.equal(done.status, 'reached');
  assert.equal(done.remaining, 0);
  assert.equal(done.monthlyNeeded, 0);
  const late = goalsViewModel(state([G({ targetDate: '2026-12-31' })]), TODAY).goals[0];
  assert.equal(late.status, 'overdue');
  assert.equal(late.monthlyNeeded, null); // no per-month figure once the deadline has passed
  assert.ok(late.remaining > 0);
  const lateDone = goalsViewModel(state([G({ targetDate: '2026-12-31', targetAmount: 50000 })]), TODAY).goals[0];
  assert.equal(lateDone.status, 'reached');
  const open = goalsViewModel(state([G({ targetDate: undefined })], [inc(3000, '2026-12-01')]), TODAY).goals[0];
  assert.equal(open.status, 'no-deadline');
  assert.equal(open.monthlyNeeded, null);
  const idle = goalsViewModel(state([G({ targetDate: undefined, accountIds: [] })]), TODAY).goals[0];
  assert.equal(idle.status, 'not-started');
  for (const g of [fast, done, late, open, idle]) assert.ok(g.statusText.length > 0);
});

test('sorted by deadline (none last) then name; eligible accounts exclude liabilities and deleted', () => {
  const vm = goalsViewModel(state([
    G({ id: 'c', name: 'Car', targetDate: undefined }), G({ id: 'b', name: 'Bike', targetDate: '2028-01-01' }),
    G({ id: 'a', name: 'Visa fee', targetDate: '2027-03-01' }), G({ id: 'z', name: 'Deleted', deletedAt: 'x' }),
  ]), TODAY);
  assert.deepEqual(vm.goals.map((g) => g.id), ['a', 'b', 'c']);
  assert.deepEqual(vm.eligibleAccounts.map((a) => a.id), ['sb', 'pot']); // by name
  assert.equal(vm.isEmpty, false);
  assert.equal(goalsViewModel(state([]), TODAY).isEmpty, true);
});

test('linked account that was deleted is ignored, no NaN', () => {
  const g = goalsViewModel(state([G({ accountIds: ['old', 'ghost'] })]), TODAY).goals[0];
  assert.equal(g.saved, 0);
  assert.deepEqual(g.accountNames, []);
  assert.ok(Number.isFinite(g.pct));
});

test('demo goal renders', () => {
  const d = demoData(TODAY);
  const vm = goalsViewModel({ ...d, settings: { displayCurrency: 'INR', rates } }, TODAY);
  assert.equal(vm.goals.length, 1);
  assert.ok(Number.isFinite(vm.goals[0].saved));
});

test('goalFromForm: valid goal', () => {
  const g = goalFromForm({ name: '  Visa fee ', amountText: '1,250.50', currency: 'GBP', targetDate: '2027-06-01', accountIds: ['pot', 'sb'] }, accounts, TODAY);
  assert.deepEqual(g, { name: 'Visa fee', targetAmount: 125050, currency: 'GBP', targetDate: '2027-06-01', accountIds: ['pot', 'sb'] });
  const open = goalFromForm({ name: 'Rainy day', amountText: '500', currency: 'INR', targetDate: '', accountIds: ['sb'] }, accounts, TODAY);
  assert.equal(open.targetDate, undefined);
  assert.ok('targetDate' in open); // explicit, so an edit clears a removed deadline
});

test('goalFromForm: errors name the field', () => {
  const base = { name: 'X', amountText: '100', currency: 'GBP', targetDate: '', accountIds: ['pot'] };
  const err = (o) => { try { goalFromForm({ ...base, ...o }, accounts, TODAY); } catch (e) { return [e.message, e.field]; } return null; };
  assert.deepEqual(err({ name: ' ' }), ['Give the goal a name', 'name']);
  assert.equal(err({ name: 'x'.repeat(GOAL_NAME_MAX + 1) })[1], 'name');
  assert.deepEqual(err({ amountText: '12,50' }), ['Use a point for pence, e.g. 12.50', 'amount']);
  assert.equal(err({ amountText: '0' })[1], 'amount');
  assert.equal(err({ amountText: 'abc' })[1], 'amount');
  assert.equal(err({ currency: 'USD' })[1], 'currency');
  assert.equal(err({ targetDate: '2027-02-30' })[1], 'date');
  assert.equal(err({ targetDate: '2027-01-09' })[1], 'date'); // past
  assert.equal(err({ accountIds: [] })[1], 'accounts');
  assert.equal(err({ accountIds: ['card'] })[1], 'accounts'); // liabilities can't hold savings
  assert.equal(err({ accountIds: ['old'] })[1], 'accounts');
  // An unchanged past deadline is allowed when editing.
  assert.equal(err({ targetDate: '2026-12-01', keepDate: '2026-12-01' }), null);
});

test('goalStatus is shared with Home: same text and tone for every status', async () => {
  const { goalStatus } = await import('../js/ui/goals-vm.js');
  const { homeViewModel } = await import('../js/ui/home-vm.js');
  const cases = [G(), G({ targetDate: undefined }), G({ targetDate: '2026-12-01' }), G({ targetAmount: 1000 }), G({ targetDate: '2099-01-01' })];
  for (const goal of cases) {
    const st = state([goal], [inc(3000, '2026-12-01')]);
    const g = goalsViewModel(st, TODAY).goals[0];
    const home = homeViewModel(st, TODAY).goal;
    assert.equal(home.statusText, g.statusText, goal.targetDate ?? 'no deadline');
    assert.equal(home.tone, g.tone);
    assert.ok(['positive', 'warning', 'muted'].includes(g.tone));
    assert.equal(typeof goalStatus, 'function');
  }
  const open = goalsViewModel(state([G({ targetDate: undefined })], [inc(3000, '2026-12-01')]), TODAY).goals[0];
  assert.match(open.statusText, /^At this pace, reached /);
});

import { maturesToOptions } from '../js/ui/account-form.js';
test('hidden accounts are left out of the goal and matures-to pickers, except the one already chosen', () => {
  const accts = [
    { id: 'a', name: 'A Current', type: 'current', currency: 'GBP' },
    { id: 'h', name: 'Hidden Savings', type: 'savings', currency: 'GBP', hidden: true },
    { id: 'hc', name: 'Hidden Current', type: 'current', currency: 'GBP', hidden: true },
    { id: 'd', name: 'Deposit', type: 'deposit', currency: 'GBP', maturesToAccountId: 'hc' },
  ];
  assert.deepEqual(eligibleAccounts(accts).map((a) => a.id), ['a', 'd']);
  assert.deepEqual(eligibleAccounts(accts, ['h']).map((a) => a.id), ['a', 'd', 'h']);
  assert.deepEqual(maturesToOptions(accts, null).map((a) => a.id), ['a']);
  assert.deepEqual(maturesToOptions(accts, accts[3]).map((a) => a.id), ['a', 'hc']);
  // validation still accepts a goal that already uses a hidden account
  assert.doesNotThrow(() => goalFromForm({ name: 'G', amountText: '10', currency: 'GBP', accountIds: ['h'] }, accts, '2027-01-15'));
});
