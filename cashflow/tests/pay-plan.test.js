import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFromForm, payFromAccounts } from '../js/ui/pay-plan.js';
import { amountsOwed } from '../js/ledger.js';

const accounts = [
  { id: 'later', type: 'pay_later', currency: 'GBP' },
  { id: 'card', type: 'credit_card', currency: 'GBP' },
  { id: 'bank', type: 'current', currency: 'GBP' },
  { id: 'inr', type: 'current', currency: 'INR' },
  { id: 'pal', type: 'shared', currency: 'GBP' },
];
const form = { total: 10000, parts: 3, firstDate: '2027-01-31', date: '2027-01-01', payFromId: 'card', accountId: 'later' };

test('plan: shares add up to the total, monthly, spare pennies first', () => {
  const list = planFromForm(form, accounts, 'e1');
  assert.deepEqual(list.map((i) => [i.dueDate, i.amount]), [['2027-01-31', 3334], ['2027-02-28', 3333], ['2027-03-31', 3333]]);
  assert.ok(list.every((i) => i.payFromId === 'card' && i.entryId === 'e1' && i.paid === false && i.id));
});

test('plan: a single payment is one instalment of the whole amount', () => {
  assert.deepEqual(planFromForm({ ...form, parts: 1 }, accounts, 'e1').map((i) => i.amount), [10000]);
});

test('plan: needs an account to repay from, and a date on or after the purchase', () => {
  assert.throws(() => planFromForm({ ...form, payFromId: null }, accounts, 'e1'), (e) => e.field === 'payFrom');
  assert.throws(() => planFromForm({ ...form, payFromId: 'inr' }, accounts, 'e1'), (e) => e.field === 'payFrom');
  assert.throws(() => planFromForm({ ...form, firstDate: '2026-12-31' }, accounts, 'e1'), (e) => e.field === 'firstDate');
  assert.throws(() => planFromForm({ ...form, total: 2 }, accounts, 'e1'), (e) => e.field === 'amount');
});

test('plan: repaid from cards and money accounts in the same currency only', () => {
  assert.deepEqual(payFromAccounts(accounts, 'GBP').map((a) => a.id), ['card', 'bank']);
});

test('plan: deleting the purchase takes its payments off what is owed', () => {
  const acc = { ...accounts[0], instalments: planFromForm(form, accounts, 'e1') };
  const buy = { id: 'e1', kind: 'spend', accountId: 'later', amount: 10000, currency: 'GBP', date: '2027-01-01' };
  assert.equal(amountsOwed([acc], [buy], '2027-01-02').length, 3);
  assert.equal(amountsOwed([acc], [buy], '2027-01-02')[0].payFromId, 'card');
  assert.equal(amountsOwed([acc], [{ ...buy, deletedAt: 'x' }], '2027-01-02').length, 0);
  assert.equal(amountsOwed([acc], [], '2027-01-02').length, 0);
});
