import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rulesViewModel, rulePatchFromForm } from '../js/ui/settings-vm.js';
import { parseTxnQuery } from '../js/ui/txn-vm.js';
import { demoData } from '../js/seed-demo.js';

const TODAY = '2027-01-10';
const accounts = [{ id: 'uk', name: 'UK Current', type: 'current', currency: 'GBP' }];
const R = (o) => ({ id: 'r', kind: 'spend', accountId: 'uk', amount: 999, currency: 'GBP', frequency: 'monthly', dayOfMonth: 12, startDate: '2026-10-12', categoryId: 'subscriptions', note: 'Streaming', ...o });
const state = (rules) => ({ accounts, rules, entries: [], goals: [], settings: { displayCurrency: 'GBP' } });

test('rulesViewModel: next date on/after today, sorted by next date, ended rules last', () => {
  const vm = rulesViewModel(state([
    R({ id: 'a', dayOfMonth: 25, startDate: '2026-10-25' }),
    R({ id: 'b' }),
    R({ id: 'c', frequency: 'weekly', startDate: '2027-01-08', dayOfMonth: undefined }),
    R({ id: 'd', endDate: '2026-12-31' }),
    R({ id: 'x', deletedAt: 'y' }),
  ]), TODAY);
  assert.deepEqual(vm.map((r) => [r.id, r.nextDate]), [['b', '2027-01-12'], ['c', '2027-01-15'], ['a', '2027-01-25'], ['d', null]]);
  const b = vm[0];
  assert.equal(b.title, 'Streaming');
  assert.equal(b.accountName, 'UK Current');
  assert.equal(b.cadence, 'Monthly on the 12th');
  assert.equal(b.ended, false);
  assert.equal(vm[3].ended, true);
  assert.equal(vm[1].cadence, 'Weekly on Fridays');
});

test('rulesViewModel: title falls back to category / Transfer; demo rules all listed', () => {
  const [r] = rulesViewModel(state([R({ note: undefined })]), TODAY);
  assert.equal(r.title, 'Subscriptions');
  const [t] = rulesViewModel(state([R({ kind: 'transfer', toAccountId: 'ghost', note: '', categoryId: undefined })]), TODAY);
  assert.equal(t.title, 'Transfer');
  const d = demoData(TODAY);
  assert.equal(rulesViewModel({ ...d, settings: {} }, TODAY).length, d.rules.length);
  assert.equal(rulesViewModel(state([R({ frequency: 'yearly', startDate: '2026-03-04' })]), TODAY)[0].cadence, 'Yearly on 4 Mar');
});

test('rulePatchFromForm: strict amount; optional end date after start', () => {
  const rule = R();
  assert.deepEqual(rulePatchFromForm({ amountText: '12.99', endDate: '' }, rule), { amount: 1299, endDate: undefined });
  assert.deepEqual(rulePatchFromForm({ amountText: '12.99', endDate: '2027-06-30' }, rule), { amount: 1299, endDate: '2027-06-30' });
  const err = (f) => { try { rulePatchFromForm(f, rule); } catch (e) { return e.field; } return null; };
  assert.equal(err({ amountText: '12,50' }), 'amount');
  assert.equal(err({ amountText: '0' }), 'amount');
  assert.equal(err({ amountText: '5', endDate: '2026-10-01' }), 'endDate');
  assert.equal(err({ amountText: '5', endDate: '2027-13-01' }), 'endDate');
  // Cross-currency transfer rules keep toAmount in step with the same rate.
  const x = R({ kind: 'transfer', toAccountId: 'in', amount: 10000, toAmount: 1100000, rate: 110 });
  assert.deepEqual(rulePatchFromForm({ amountText: '200', endDate: '' }, x), { amount: 20000, endDate: undefined, toAmount: 2200000 });
});

test('parseTxnQuery: account, category, from/to; junk ignored', () => {
  assert.deepEqual(parseTxnQuery('#/transactions'), {});
  assert.deepEqual(parseTxnQuery('#/transactions?account=abc'), { accountId: 'abc' });
  assert.deepEqual(parseTxnQuery('#/transactions?category=groceries&from=2027-01-01&to=2027-01-31'),
    { categoryId: 'groceries', kind: 'spend', from: '2027-01-01', to: '2027-01-31' });
  assert.deepEqual(parseTxnQuery('#/transactions?from=2027-02-30&to=nope&category='), {});
  assert.deepEqual(parseTxnQuery('#/transactions?from=2027-02-01&to=2027-01-01'), {}); // reversed range dropped
  assert.deepEqual(parseTxnQuery('#/transactions?category=custom-pets%20x'), { categoryId: 'custom-pets x', kind: 'spend' });
});

test('eraseIntro mentions the app PIN only when one is set', async () => {
  const { eraseIntro } = await import('../js/ui/settings-vm.js');
  assert.equal(eraseIntro('2 accounts', false), 'This permanently deletes 2 accounts and your settings from this device. There is no undo.');
  assert.equal(eraseIntro('2 accounts', true), 'This permanently deletes 2 accounts, your settings and the app PIN from this device. There is no undo.');
});
