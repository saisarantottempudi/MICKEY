import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountBalance, netWorth, amountsOwed, spendByCategory } from '../js/ledger.js';
import { isLiability, isSpendable, SPEND_CATEGORIES, INCOME_CATEGORIES } from '../js/models.js';

const cur = { id: 'cur', name: 'Current', type: 'current', currency: 'GBP', openingBalance: 100000 };
const card = { id: 'card', name: 'Card', type: 'credit_card', currency: 'GBP', openingBalance: 0, statementDay: 1, dueDay: 25 };
const spend = (o) => ({ id: Math.random().toString(36), kind: 'spend', date: '2027-01-05', currency: 'GBP', updatedAt: 1, ...o });

test('models helpers and categories', () => {
  assert.equal(isLiability(card), true);
  assert.equal(isLiability(cur), false);
  assert.equal(isSpendable(cur), true);
  assert.equal(isSpendable({ type: 'pot' }), false);
  assert.equal(isSpendable({ type: 'pot', spendable: true }), true);
  assert.equal(isSpendable({ type: 'current', spendable: false }), false);
  assert.equal(SPEND_CATEGORIES.length, 21);
  assert.deepEqual(INCOME_CATEGORIES.map((c) => c.id), ['salary', 'interest', 'other']);
});

test('balances: spend, card liability, transfer', () => {
  const s1 = spend({ accountId: 'cur', amount: 2500 });
  assert.equal(accountBalance(cur, [s1]), 97500);
  const s2 = spend({ accountId: 'card', amount: 5000 });
  assert.equal(accountBalance(card, [s2]), -5000);
  const t = { id: 't', kind: 'transfer', date: '2027-01-06', accountId: 'cur', toAccountId: 'card', amount: 5000, currency: 'GBP', updatedAt: 1 };
  assert.equal(accountBalance(cur, [s1, s2, t]), 92500);
  assert.equal(accountBalance(card, [s1, s2, t]), 0);
  const rates = { GBP_INR: 110 };
  assert.equal(netWorth([cur, card], [s1, s2], rates, 'GBP'), netWorth([cur, card], [s1, s2, t], rates, 'GBP'));
});

test('cross-currency transfer uses toAmount', () => {
  const inr = { id: 'inr', name: 'INR', type: 'current', currency: 'INR', openingBalance: 0 };
  const t = { id: 't', kind: 'transfer', date: '2027-01-06', accountId: 'cur', toAccountId: 'inr', amount: 1000, toAmount: 110000, currency: 'GBP', updatedAt: 1 };
  assert.equal(accountBalance(cur, [t]), 99000);
  assert.equal(accountBalance(inr, [t]), 110000);
});

test('income adds; soft-deleted entries ignored everywhere', () => {
  const inc = { id: 'i', kind: 'income', date: '2027-01-02', accountId: 'cur', amount: 3000, currency: 'GBP', updatedAt: 1 };
  const del = spend({ accountId: 'cur', amount: 999, deletedAt: 5 });
  assert.equal(accountBalance(cur, [inc, del]), 103000);
  assert.deepEqual(spendByCategory([del], { from: '2027-01-01', to: '2027-01-31' }, { GBP_INR: 110 }, 'GBP'), {});
  assert.equal(netWorth([cur], [del], { GBP_INR: 110 }, 'GBP'), 100000);
  const owedCard = { ...card };
  assert.deepEqual(amountsOwed([owedCard], [spend({ accountId: 'card', amount: 100, deletedAt: 1 })], '2027-01-10'), []);
});

test('netWorth converts to display currency', () => {
  const inr = { id: 'inr', name: 'INR', type: 'savings', currency: 'INR', openingBalance: 1100000 };
  assert.equal(netWorth([cur, inr], [], { GBP_INR: 110 }, 'GBP'), 110000);
  assert.equal(netWorth([cur, inr], [], { GBP_INR: 110 }, 'INR'), 11000000 + 1100000);
});

test('spendByCategory counts spend only, converts INR to GBP', () => {
  const entries = [
    spend({ accountId: 'cur', amount: 2000, categoryId: 'groceries' }),
    spend({ accountId: 'inr', amount: 11000, currency: 'INR', categoryId: 'groceries' }),
    spend({ accountId: 'cur', amount: 500, categoryId: 'takeout', date: '2027-02-01' }),
    { id: 'i', kind: 'income', date: '2027-01-02', accountId: 'cur', amount: 9999, currency: 'GBP', categoryId: 'salary', updatedAt: 1 },
    { id: 't', kind: 'transfer', date: '2027-01-03', accountId: 'cur', toAccountId: 'card', amount: 7777, currency: 'GBP', updatedAt: 1 },
  ];
  assert.deepEqual(spendByCategory(entries, { from: '2027-01-01', to: '2027-01-31' }, { GBP_INR: 110 }, 'GBP'), { groceries: 2100 });
});

test('amountsOwed: card due date, zero card, pay_later instalments', () => {
  const owing = spend({ accountId: 'card', amount: 42000 });
  assert.deepEqual(amountsOwed([card], [owing], '2027-01-10'), [{ accountId: 'card', amount: 42000, dueDate: '2027-01-25' }]);
  assert.deepEqual(amountsOwed([card], [owing], '2027-01-26'), [{ accountId: 'card', amount: 42000, dueDate: '2027-02-25' }]);
  assert.deepEqual(amountsOwed([card], [], '2027-01-10'), []);
  const pl = { id: 'pl', name: 'PL', type: 'pay_later', currency: 'GBP', openingBalance: 0,
    instalments: [{ dueDate: '2027-01-12', amount: 9500 }, { dueDate: '2027-02-12', amount: 9500, paid: true }] };
  assert.deepEqual(amountsOwed([pl], [], '2027-01-10'), [{ accountId: 'pl', amount: 9500, dueDate: '2027-01-12' }]);
  const out = amountsOwed([card, pl], [owing], '2027-01-10');
  assert.deepEqual(out.map((d) => d.dueDate), ['2027-01-12', '2027-01-25']);
});

test('amountsOwed clamps dueDay to month length', () => {
  const c = { ...card, dueDay: 31 };
  assert.equal(amountsOwed([c], [spend({ accountId: 'card', amount: 1 })], '2027-02-10')[0].dueDate, '2027-02-28');
});
