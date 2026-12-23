// Final review should-fix (1): a £ on a rupee amount or ₹ on a pound amount is refused, never guessed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { symbolMismatch } from '../js/format.js';
import { entryFromForm, affordFromForm, amountEcho } from '../js/ui/entry-form.js';
import { accountFromForm } from '../js/ui/account-form.js';
import { goalFromForm } from '../js/ui/goals-vm.js';
import { rulePatchFromForm } from '../js/ui/settings-vm.js';
import { bufferFromForm } from '../js/settings-logic.js';
import { splitFromForm } from '../js/split.js';

const GBP_MSG = 'That looks like £… — switch the currency chip or remove the symbol';
const INR_MSG = 'That looks like ₹… — switch the currency chip or remove the symbol';
const throwsMsg = (fn, msg, field) => assert.throws(fn, (e) => { assert.equal(e.message, msg); if (field) assert.equal(e.field, field); return true; });

test('symbolMismatch: only a leading symbol of the other currency', () => {
  assert.equal(symbolMismatch('£12', 'INR'), GBP_MSG);
  assert.equal(symbolMismatch(' ₹ 1,00,000', 'GBP'), INR_MSG);
  assert.equal(symbolMismatch('£12', 'GBP'), null);
  assert.equal(symbolMismatch('₹12', 'INR'), null);
  assert.equal(symbolMismatch('12', 'GBP'), null);
  assert.equal(symbolMismatch('', 'GBP'), null);
  assert.equal(symbolMismatch(null, 'INR'), null);
  assert.equal(symbolMismatch('£12', undefined), null);
});

const accounts = [
  { id: 'g', name: 'Demo Current', type: 'current', currency: 'GBP', openingBalance: 0 },
  { id: 'i', name: 'Demo Rupee', type: 'savings', currency: 'INR', openingBalance: 0 },
  { id: 'f', name: 'Demo Flat', type: 'shared', currency: 'GBP', openingBalance: 0 },
];

test('entry form: amount and received amount', () => {
  throwsMsg(() => entryFromForm({ kind: 'spend', amountText: '₹12', accountId: 'g', date: '2027-01-15' }, accounts), INR_MSG, 'amount');
  throwsMsg(() => entryFromForm({ kind: 'spend', amountText: '£12', accountId: 'i', date: '2027-01-15' }, accounts), GBP_MSG, 'amount');
  assert.equal(entryFromForm({ kind: 'spend', amountText: '£12', accountId: 'g', date: '2027-01-15' }, accounts).amount, 1200);
  throwsMsg(() => entryFromForm({ kind: 'transfer', amountText: '10', accountId: 'g', toAccountId: 'i', toAmountText: '£1100', date: '2027-01-15' }, accounts), GBP_MSG, 'toAmount');
  assert.deepEqual(amountEcho('₹5', 'GBP'), { text: INR_MSG, ok: false });
});

test('afford, opening, credit limit, instalment, goal, buffer, rule, split share', () => {
  const st = { accounts, entries: [], rules: [], goals: [], settings: { displayCurrency: 'GBP', rates: { GBP_INR: 119 } } };
  throwsMsg(() => affordFromForm({ amountText: '£5', currency: 'INR', date: '2027-01-15' }, st, '2027-01-15'), GBP_MSG, 'amount');
  throwsMsg(() => accountFromForm({ type: 'current', name: 'X', currency: 'GBP', openingText: '₹5' }, undefined, { accounts: [] }), INR_MSG, 'opening');
  throwsMsg(() => accountFromForm({ type: 'credit_card', name: 'X', currency: 'INR', openingText: '', statementDay: 1, dueDay: 20, creditLimitText: '£5' }, undefined, { accounts: [] }), GBP_MSG, 'creditLimit');
  throwsMsg(() => accountFromForm({ type: 'pay_later', name: 'X', currency: 'GBP', instalments: [{ dueDate: '2027-02-01', amountText: '₹40' }] }, undefined, { accounts: [] }), INR_MSG, 'instalment-0-amount');
  throwsMsg(() => goalFromForm({ name: 'Visa', amountText: '£500', currency: 'INR', accountIds: ['i'] }, accounts, '2027-01-15'), GBP_MSG, 'amount');
  assert.throws(() => bufferFromForm({ amountText: '₹500', currency: 'GBP' }), (e) => e.message === INR_MSG);
  throwsMsg(() => rulePatchFromForm({ amountText: '₹5', endDate: '' }, { currency: 'GBP', startDate: '2027-01-01' }), INR_MSG, 'amount');
  throwsMsg(() => splitFromForm({ kind: 'spend', amountText: '9', accountId: 'g', date: '2027-01-15', categoryId: 'groceries', sharedId: 'f', myShareText: '₹3' }, accounts, {}, 'sg'), INR_MSG, 'myShare');
});

// Fix wave 2: previews (Add sheet total, received rate line, split help, instalment total) use the same rule.
import { amountOrNull } from '../js/format.js';
import { splitHelp } from '../js/ui/split-panel.js';
test('previews: amountOrNull refuses the other currency symbol; split help shows the hint', () => {
  assert.equal(amountOrNull('£12', 'GBP'), 1200);
  assert.equal(amountOrNull('₹12', 'GBP'), null);
  assert.equal(amountOrNull('abc', 'GBP'), null);
  assert.equal(amountOrNull('12', undefined), 1200);
  const r = splitHelp({ total: 1000, peopleText: '2', myShareText: '₹3', touched: true, currency: 'GBP', sharedName: 'Demo Flat' });
  assert.equal(r.text, INR_MSG);
});
