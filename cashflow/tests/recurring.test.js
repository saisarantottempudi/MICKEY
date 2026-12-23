import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandRecurring, projectInterest, maturityEvents } from '../js/recurring.js';

const rule = (o) => ({ id: 'r1', kind: 'spend', accountId: 'cur', amount: 5000, currency: 'GBP', frequency: 'monthly', startDate: '2027-01-01', ...o });
const dates = (xs) => xs.map((e) => e.date);

test('monthly dayOfMonth 31 clamps to month length', () => {
  const out = expandRecurring([rule({ dayOfMonth: 31 })], '2027-01-01', '2027-04-30');
  assert.deepEqual(dates(out), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.equal(out[0].projected, true);
  assert.equal(out[0].id, 'r1@2027-01-31');
  assert.equal(out[0].kind, 'spend');
  assert.equal(out[0].amount, 5000);
  assert.equal(out[0].accountId, 'cur');
});

test('monthly without dayOfMonth uses startDate day; window excludes earlier', () => {
  const out = expandRecurring([rule({ startDate: '2027-01-15' })], '2027-02-01', '2027-03-31');
  assert.deepEqual(dates(out), ['2027-02-15', '2027-03-15']);
});

test('weekly repeats every 7 days within window', () => {
  const out = expandRecurring([rule({ frequency: 'weekly', startDate: '2027-01-04' })], '2027-01-04', '2027-01-24');
  assert.deepEqual(dates(out), ['2027-01-04', '2027-01-11', '2027-01-18']);
  const later = expandRecurring([rule({ frequency: 'weekly', startDate: '2027-01-04' })], '2027-01-10', '2027-01-20');
  assert.deepEqual(dates(later), ['2027-01-11', '2027-01-18']);
});

test('endDate is inclusive upper bound', () => {
  const out = expandRecurring([rule({ frequency: 'weekly', startDate: '2027-01-04', endDate: '2027-01-11' })], '2027-01-01', '2027-02-28');
  assert.deepEqual(dates(out), ['2027-01-04', '2027-01-11']);
});

test('yearly repeats on start month/day, Feb 29 clamps', () => {
  const out = expandRecurring([rule({ frequency: 'yearly', startDate: '2028-02-29' })], '2028-01-01', '2030-12-31');
  assert.deepEqual(dates(out), ['2028-02-29', '2029-02-28', '2030-02-28']);
});

test('sorted by date then rule order; transfer fields carried', () => {
  const a = rule({ id: 'a', frequency: 'weekly', startDate: '2027-01-04' });
  const b = rule({ id: 'b', kind: 'transfer', toAccountId: 'sav', startDate: '2027-01-04', frequency: 'monthly' });
  const out = expandRecurring([a, b], '2027-01-01', '2027-01-12');
  assert.deepEqual(out.map((e) => e.id), ['a@2027-01-04', 'b@2027-01-04', 'a@2027-01-11']);
  assert.equal(out[1].toAccountId, 'sav');
});

test('rule starting after window yields nothing', () => {
  assert.deepEqual(expandRecurring([rule({ startDate: '2028-01-01' })], '2027-01-01', '2027-12-31'), []);
});

const dep = { id: 'dep', type: 'deposit', currency: 'GBP', rateAPR: 4.8 };

test('projectInterest: monthly month-end income entries', () => {
  const out = projectInterest(dep, 100000, '2027-01-01', '2027-03-31');
  assert.deepEqual(dates(out), ['2027-01-31', '2027-02-28', '2027-03-31']);
  for (const e of out) {
    assert.equal(e.kind, 'income');
    assert.equal(e.amount, 400);
    assert.equal(e.categoryId, 'interest');
    assert.equal(e.accountId, 'dep');
    assert.equal(e.currency, 'GBP');
    assert.equal(e.projected, true);
  }
});

test('projectInterest: window bounds, no rate, non-positive balance', () => {
  assert.deepEqual(dates(projectInterest(dep, 100000, '2027-02-01', '2027-02-27')), []);
  assert.deepEqual(dates(projectInterest(dep, 100000, '2027-01-31', '2027-01-31')), ['2027-01-31']);
  assert.deepEqual(projectInterest({ ...dep, rateAPR: undefined }, 100000, '2027-01-01', '2027-03-31'), []);
  assert.deepEqual(projectInterest({ ...dep, rateAPR: 0 }, 100000, '2027-01-01', '2027-03-31'), []);
  assert.deepEqual(projectInterest(dep, -100000, '2027-01-01', '2027-03-31'), []);
  assert.deepEqual(projectInterest(dep, 0, '2027-01-01', '2027-03-31'), []);
});

test('maturityEvents: transfer of projected balance on maturity date', () => {
  const accts = [{ ...dep, maturityDate: '2027-03-15', maturesToAccountId: 'cur' }];
  const out = maturityEvents(accts, { dep: 123456 }, '2027-01-01', '2027-12-31');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'transfer');
  assert.equal(out[0].date, '2027-03-15');
  assert.equal(out[0].accountId, 'dep');
  assert.equal(out[0].toAccountId, 'cur');
  assert.equal(out[0].amount, 123456);
  assert.equal(out[0].currency, 'GBP');
  assert.equal(out[0].projected, true);
});

test('maturityEvents: outside window, no target, missing/zero balance, non-deposit', () => {
  const m = { ...dep, maturityDate: '2027-03-15', maturesToAccountId: 'cur' };
  assert.deepEqual(maturityEvents([m], { dep: 1000 }, '2027-04-01', '2027-12-31'), []);
  assert.deepEqual(maturityEvents([{ ...m, maturesToAccountId: undefined }], { dep: 1000 }, '2027-01-01', '2027-12-31'), []);
  assert.deepEqual(maturityEvents([m], {}, '2027-01-01', '2027-12-31'), []);
  assert.deepEqual(maturityEvents([m], { dep: 0 }, '2027-01-01', '2027-12-31'), []);
  assert.deepEqual(maturityEvents([{ ...m, type: 'savings' }], { dep: 1000 }, '2027-01-01', '2027-12-31'), []);
});
