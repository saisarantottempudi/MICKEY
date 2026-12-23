import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountsViewModel } from '../js/ui/accounts-vm.js';

const TODAY = '2027-01-10';
const rates = { GBP_INR: 100, asOf: '2027-01-10', source: 'api', stale: false };
const accounts = [
  { id: 'cur', name: 'Zeta Current', type: 'current', currency: 'GBP', openingBalance: 100000 },
  { id: 'cash', name: 'Alpha Cash', type: 'cash', currency: 'GBP', openingBalance: 5000 },
  { id: 'sb', name: 'India SB', type: 'savings', currency: 'INR', openingBalance: 1000000, rateAPR: 3.5 },
  { id: 'pot', name: 'Holiday', type: 'pot', currency: 'GBP', openingBalance: 20000, parentId: 'cur' },
  { id: 'fd', name: 'FD', type: 'deposit', currency: 'INR', openingBalance: 5000000, rateAPR: 7, maturityDate: '2027-06-30' },
  { id: 'card', name: 'Card', type: 'credit_card', currency: 'GBP', openingBalance: -42000, creditLimit: 200000, statementDay: 1, dueDay: 20 },
  { id: 'card2', name: 'Another Card', type: 'credit_card', currency: 'GBP', openingBalance: 0, dueDay: 5 },
  { id: 'pl', name: 'Demo Pay Later', type: 'pay_later', currency: 'GBP', openingBalance: -8000,
    instalments: [{ dueDate: '2027-03-01', amount: 4000, paid: false }, { dueDate: '2027-01-01', amount: 4000, paid: true }, { dueDate: '2027-02-01', amount: 4000, paid: false }] },
  { id: 'hid', name: 'Old', type: 'current', currency: 'GBP', openingBalance: 1000, hidden: true },
  { id: 'del', name: 'Deleted', type: 'current', currency: 'GBP', openingBalance: 999, deletedAt: 'x' },
];
const entries = [
  { id: 'e1', kind: 'spend', date: '2027-01-05', accountId: 'card', amount: 8000, currency: 'GBP' },
  { id: 'e2', kind: 'spend', date: '2027-01-20', accountId: 'cur', amount: 50000, currency: 'GBP' }, // future: excluded
  { id: 'e3', kind: 'income', date: '2027-01-10', accountId: 'cur', amount: 1000, currency: 'GBP' },  // today: included
  { id: 'e4', kind: 'spend', date: '2027-01-01', accountId: 'cur', amount: 999, currency: 'GBP', deletedAt: 'x' },
];
const state = (o = {}) => ({ accounts, entries, rules: [], goals: [], settings: { displayCurrency: 'GBP', rates }, ...o });
const isFiniteDeep = (v) => (typeof v === 'number' ? Number.isFinite(v)
  : v && typeof v === 'object' ? Object.values(v).every(isFiniteDeep) : true);

test('groups in fixed order, rows sorted by name, empty groups omitted', () => {
  const vm = accountsViewModel(state(), TODAY);
  assert.deepEqual(vm.groups.map((g) => g.id), ['cash', 'savings', 'deposits', 'cards']);
  assert.deepEqual(vm.groups.map((g) => g.title), ['Cash & Banking', 'Savings & Pots', 'Deposits', 'Cards & Pay-later']);
  assert.deepEqual(vm.groups[0].rows.map((r) => r.id), ['cash', 'cur']);
  assert.deepEqual(vm.groups[1].rows.map((r) => r.id), ['pot', 'sb']);
  assert.deepEqual(vm.groups[3].rows.map((r) => r.id), ['card2', 'card', 'pl']);
  const noDeposit = accountsViewModel(state({ accounts: accounts.filter((a) => a.type !== 'deposit') }), TODAY);
  assert.deepEqual(noDeposit.groups.map((g) => g.id), ['cash', 'savings', 'cards']);
});

test('balances use entries dated on or before today, in native currency', () => {
  const vm = accountsViewModel(state(), TODAY);
  const row = (id) => vm.groups.flatMap((g) => g.rows).find((r) => r.id === id);
  assert.equal(row('cur').balance, 101000);
  assert.equal(row('card').balance, -50000);
  assert.equal(row('sb').balance, 1000000);
  assert.equal(row('sb').currency, 'INR');
  assert.equal(row('sb').converted, 10000);
  assert.equal(row('pot').parentName, 'Zeta Current');
  assert.equal(row('sb').rateAPR, 3.5);
  assert.equal(row('fd').maturityDate, '2027-06-30');
});

test('utilisation for cards with a limit; due dates for cards and pay-later', () => {
  const vm = accountsViewModel(state(), TODAY);
  const row = (id) => vm.groups.flatMap((g) => g.rows).find((r) => r.id === id);
  assert.equal(row('card').utilisation, 0.25);
  assert.equal(row('card').creditLimit, 200000);
  assert.equal(row('card2').utilisation, null);
  assert.equal(row('cur').utilisation, null);
  assert.equal(row('card').dueDate, '2027-01-20');
  assert.equal(row('card').dueAmount, 50000);
  assert.equal(row('card2').dueDate, null);
  assert.equal(row('pl').dueDate, '2027-02-01');
  assert.equal(row('pl').dueAmount, 4000);
  // instalments: unpaid by date first, then paid
  assert.deepEqual(row('pl').instalments.map((i) => [i.index, i.dueDate, i.paid]),
    [[2, '2027-02-01', false], [0, '2027-03-01', false], [1, '2027-01-01', true]]);
  const over = accountsViewModel(state({ accounts: [{ ...accounts[5], openingBalance: -300000 }] }), TODAY);
  assert.equal(over.groups[0].rows[0].utilisation, 1.54);
});

test('converted values and totals in the display currency (INR at 100)', () => {
  const vm = accountsViewModel(state({ settings: { displayCurrency: 'INR', rates } }), TODAY);
  assert.equal(vm.currency, 'INR');
  const cash = vm.groups[0];
  assert.equal(cash.total, (101000 + 5000) * 100);
  assert.equal(cash.rows.find((r) => r.id === 'cur').converted, 10100000);
  // overall total = every live account incl. hidden, entries up to today
  const gbp = 101000 + 5000 + 20000 + 10000 + 50000 - 50000 + 0 - 8000 + 1000;
  assert.equal(vm.total, gbp * 100);
});

test('hidden accounts excluded unless showHidden; count reported', () => {
  const vm = accountsViewModel(state(), TODAY);
  assert.equal(vm.groups.flatMap((g) => g.rows).some((r) => r.id === 'hid'), false);
  assert.equal(vm.hiddenCount, 1);
  const all = accountsViewModel(state(), TODAY, { showHidden: true });
  const hid = all.groups[0].rows.find((r) => r.id === 'hid');
  assert.equal(hid.hidden, true);
  assert.equal(all.groups.flatMap((g) => g.rows).some((r) => r.id === 'del'), false);
});

test('empty state is finite and flagged', () => {
  const vm = accountsViewModel({ accounts: [], entries: [], settings: {} }, TODAY);
  assert.equal(vm.isEmpty, true);
  assert.deepEqual(vm.groups, []);
  assert.equal(vm.total, 0);
  assert.equal(vm.currency, 'GBP');
  assert.ok(isFiniteDeep(vm));
  const onlyHidden = accountsViewModel(state({ accounts: [accounts[8]] }), TODAY);
  assert.equal(onlyHidden.isEmpty, false);
  assert.deepEqual(onlyHidden.groups, []);
});

test('all numbers finite with missing rates; no mutation', () => {
  const snap = JSON.stringify(accounts);
  const vm = accountsViewModel({ accounts, entries, settings: { displayCurrency: 'XYZ' } }, TODAY);
  assert.ok(isFiniteDeep(vm));
  assert.equal(JSON.stringify(accounts), snap);
});

test('balanceLabel: liabilities read as owed / credit / nothing owed at exactly zero', async () => {
  const { balanceLabel } = await import('../js/ui/accounts-vm.js');
  assert.equal(balanceLabel({ type: 'current' }, 0), 'Balance');
  assert.equal(balanceLabel({ type: 'pay_later' }, -1250), 'You owe');
  assert.equal(balanceLabel({ type: 'pay_later' }, 0), 'Nothing owed');
  assert.equal(balanceLabel({ type: 'credit_card' }, 0), 'Nothing owed');
  assert.equal(balanceLabel({ type: 'credit_card' }, 500), 'Credit');
});
