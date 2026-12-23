import { test } from 'node:test';
import assert from 'node:assert/strict';
import { affordFromForm } from '../js/ui/entry-form.js';

// Forecast brief scenario: GBP current 100000, salary 2500 on the 25th, card owing 420 due on the 20th.
// Lowest without a purchase: 58000 on 2027-01-20.
const TODAY = '2027-01-10';
const state = (settings = {}) => ({
  accounts: [
    { id: 'cur', name: 'Current', type: 'current', currency: 'GBP', openingBalance: 100000 },
    { id: 'card', name: 'Card', type: 'credit_card', currency: 'GBP', openingBalance: -42000, dueDay: 20 },
    { id: 'gone', name: 'Old', type: 'current', currency: 'GBP', openingBalance: 999999, deletedAt: 'x' },
  ],
  entries: [],
  rules: [{ id: 'sal', kind: 'income', accountId: 'cur', amount: 250000, currency: 'GBP', frequency: 'monthly', dayOfMonth: 25, startDate: '2027-01-25', categoryId: 'salary' }],
  goals: [],
  settings: { displayCurrency: 'GBP', buffer: 0, rates: { GBP_INR: 110 }, ...settings },
});
const form = (o = {}) => ({ amountText: '200', currency: 'GBP', date: '2027-01-15', ...o });
const throwsMsg = (fn, message) => assert.throws(fn, (e) => e.message === message);

test('yes: affordable, above buffer', () => {
  const r = affordFromForm(form(), state(), TODAY);
  assert.equal(r.verdict, 'yes');
  assert.equal(r.affordable, true);
  assert.equal(r.breachesBuffer, false);
  assert.equal(r.shortfall, 0);
  assert.deepEqual(r.lowest, { date: '2027-01-20', balance: 38000 });
  assert.equal(r.purchaseAmount, 20000);
  assert.equal(r.currency, 'GBP');
});

test('tight: affordable but dips below buffer', () => {
  const r = affordFromForm(form(), state({ buffer: 50000 }), TODAY);
  assert.equal(r.verdict, 'tight');
  assert.equal(r.affordable, true);
  assert.equal(r.breachesBuffer, true);
});

test('no: shortfall', () => {
  const r = affordFromForm(form({ amountText: '700' }), state(), TODAY);
  assert.equal(r.verdict, 'no');
  assert.equal(r.affordable, false);
  assert.equal(r.shortfall, 12000);
  assert.deepEqual(r.lowest, { date: '2027-01-20', balance: -12000 });
});

test('INR purchase converts to the display currency', () => {
  const r = affordFromForm(form({ amountText: '22,000', currency: 'INR' }), state(), TODAY);
  assert.equal(r.purchaseAmount, 20000);
  assert.equal(r.lowest.balance, 38000);
});

test('INR display currency: amounts in INR minor units', () => {
  const r = affordFromForm(form(), state({ displayCurrency: 'INR' }), TODAY);
  assert.equal(r.currency, 'INR');
  assert.equal(r.purchaseAmount, 2200000);
  assert.equal(r.lowest.balance, 38000 * 110);
  assert.equal(r.verdict, 'yes');
});

test('missing settings fields fall back without NaN', () => {
  const s = state();
  s.settings = {};
  const r = affordFromForm(form(), s, TODAY);
  for (const v of [r.shortfall, r.lowest.balance, r.purchaseAmount]) assert.ok(Number.isFinite(v));
});

test('invalid inputs', () => {
  for (const amountText of ['', '0', 'abc', '-1']) throwsMsg(() => affordFromForm(form({ amountText }), state(), TODAY), 'Enter an amount above zero');
  for (const date of ['', '2027-02-30', 'tomorrow']) throwsMsg(() => affordFromForm(form({ date }), state(), TODAY), 'Enter a valid date');
});

test('does not mutate state', () => {
  const s = state({ buffer: 50000 });
  const snap = JSON.stringify(s);
  affordFromForm(form(), s, TODAY);
  assert.equal(JSON.stringify(s), snap);
});

test('comma-as-decimal and symbols in the afford price', () => {
  throwsMsg(() => affordFromForm(form({ amountText: '12,50' }), state(), TODAY), 'Use a point for pence, e.g. 12.50');
  assert.equal(affordFromForm(form({ amountText: '£200' }), state(), TODAY).purchaseAmount, 20000);
  assert.equal(affordFromForm(form({ amountText: '₹22,000', currency: 'INR' }), state(), TODAY).purchaseAmount, 20000);
});

test('date must be today..today+365', () => {
  throwsMsg(() => affordFromForm(form({ date: '2027-01-09' }), state(), TODAY), 'Pick a date within the next year');
  throwsMsg(() => affordFromForm(form({ date: '2028-01-11' }), state(), TODAY), 'Pick a date within the next year');
  assert.equal(affordFromForm(form({ date: TODAY }), state(), TODAY).verdict, 'yes');
  assert.ok(affordFromForm(form({ date: '2028-01-10' }), state(), TODAY));
});

test('buffer is stored with its own currency and converted to the display currency', () => {
  // ₹55,000 at 110 = £500: dips below it -> tight, and the verdict reports the converted buffer.
  const inInr = affordFromForm(form(), state({ buffer: 5500000, bufferCurrency: 'INR' }), TODAY);
  assert.equal(inInr.verdict, 'tight');
  assert.equal(inInr.buffer, 50000);
  // ₹500 (≈ £4.55) is NOT £500: the same number in a different currency must not be read as pounds.
  const small = affordFromForm(form(), state({ buffer: 50000, bufferCurrency: 'INR' }), TODAY);
  assert.equal(small.verdict, 'yes');
  assert.equal(small.buffer, 455);
  // Legacy buffer without a currency is read in the display currency.
  assert.equal(affordFromForm(form(), state({ buffer: 50000 }), TODAY).buffer, 50000);
});
