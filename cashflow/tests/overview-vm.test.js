import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailyAllowance, upcomingBills, overviewViewModel } from '../js/ui/overview-vm.js';
import { demoData } from '../js/seed-demo.js';
import { homeViewModel } from '../js/ui/home-vm.js';

const T = '2027-01-15';
const settings = { displayCurrency: 'GBP' };
const salary = { id: 's', kind: 'income', accountId: 'a', amount: 1, currency: 'GBP', frequency: 'monthly', dayOfMonth: 25, startDate: '2026-12-25' };

test('overview: the daily figure runs to the next pay, else 30 days, and never rounds up', () => {
  assert.deepEqual(dailyAllowance(1009, [salary], T), { amount: 100, days: 10, payday: '2027-01-25' });
  assert.deepEqual(dailyAllowance(3000, [], T), { amount: 100, days: 30, payday: null });
  assert.equal(dailyAllowance(0, [], T).amount, 0);
  assert.equal(dailyAllowance(500, [{ ...salary, deletedAt: 1 }], T).payday, null);
});

test('overview: coming up mixes what is owed with repeating bills, soonest first; only owed ones can be paid', () => {
  const owed = [{ accountId: 'c', accountName: 'Card', amount: 5000, dueDate: '2027-01-20', daysUntil: 5 }];
  const rules = [{ id: 'r', kind: 'spend', accountId: 'a', amount: 999, currency: 'GBP', frequency: 'monthly', dayOfMonth: 18, startDate: '2026-12-18', note: 'Streaming' }];
  const list = upcomingBills(owed, rules, T, 'GBP', { GBP_INR: 100 });
  assert.deepEqual(list.map((b) => [b.name, b.days, b.payAccountId]), [['Streaming', 3, null], ['Card', 5, 'c']]);
});

test('overview: a pay-later account shows one Pay button, on its next payment', () => {
  const owed = ['2027-01-20', '2027-02-19'].map((dueDate) => ({ accountId: 'p', accountName: 'Later', amount: 1, dueDate }));
  assert.deepEqual(upcomingBills(owed, [], T, 'GBP', {}).map((b) => b.payAccountId), ['p', null]);
});

test('overview: demo data fills every card', () => {
  const state = { ...demoData(T), settings };
  const vm = overviewViewModel(state, homeViewModel(state, T), T);
  assert.ok(vm.perDay.amount > 0);
  assert.ok(vm.upcoming.length > 0 && vm.upcoming.length <= 6);
  assert.ok(vm.where.items.length > 0 && vm.where.items.length <= 4);
  assert.ok(vm.latest.length > 0 && vm.latest.length <= 4);
});
