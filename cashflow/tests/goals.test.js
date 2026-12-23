import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalProgress } from '../js/goals.js';

const rates = { GBP_INR: 100, asOf: '2027-01-10', source: 'manual', stale: false };
const TODAY = '2027-01-10';
const goal = { id: 'g1', name: 'Deposit', targetAmount: 500000, currency: 'GBP', targetDate: '2027-08-31', accountIds: ['pot'] };
const pot = { id: 'pot', name: 'Pot', currency: 'GBP', type: 'savings', openingBalance: 120000 };
const inc = (amount, date, extra = {}) => ({ id: `e${date}${amount}`, kind: 'income', accountId: 'pot', amount, currency: 'GBP', date, ...extra });

test('30% saved, slow rate: projects 2029-12-10, off track', () => {
  const r = goalProgress(goal, [pot], [inc(30000, '2026-12-01')], rates, TODAY);
  assert.deepEqual(r, { saved: 150000, pct: 30, monthlyRate: 10000, projectedDate: '2029-12-10', onTrack: false });
});

test('fast rate: projects 2027-06-10, on track', () => {
  const entries = [
    { id: 'early', kind: 'spend', accountId: 'pot', amount: 90000, currency: 'GBP', date: '2026-09-01' },
    inc(240000, '2026-12-01'),
  ];
  const r = goalProgress(goal, [{ ...pot, openingBalance: 0 }], entries, rates, TODAY);
  assert.equal(r.saved, 150000);
  assert.equal(r.monthlyRate, 80000);
  assert.equal(r.projectedDate, '2027-06-10');
  assert.equal(r.onTrack, true);
});

test('rate <= 0: no projection', () => {
  const flat = goalProgress(goal, [pot], [], rates, TODAY);
  assert.equal(flat.monthlyRate, 0);
  assert.equal(flat.projectedDate, null);
  assert.equal(flat.onTrack, false);
  const neg = goalProgress(goal, [pot], [{ id: 'x', kind: 'spend', accountId: 'pot', amount: 6000, currency: 'GBP', date: '2026-12-20' }], rates, TODAY);
  assert.equal(neg.monthlyRate, -2000);
  assert.equal(neg.projectedDate, null);
  assert.equal(neg.onTrack, false);
});

test('pct caps at 100 and reached goal is on track today', () => {
  const r = goalProgress(goal, [{ ...pot, openingBalance: 900000 }], [], rates, TODAY);
  assert.equal(r.pct, 100);
  assert.equal(r.projectedDate, TODAY);
  assert.equal(r.onTrack, true);
});

test('no accounts / unknown accounts: saved 0, no NaN', () => {
  for (const g of [{ ...goal, accountIds: [] }, { ...goal, accountIds: ['ghost'] }]) {
    const r = goalProgress(g, [pot], [], rates, TODAY);
    assert.deepEqual(r, { saved: 0, pct: 0, monthlyRate: 0, projectedDate: null, onTrack: false });
  }
});

test('target 0 never divides by zero', () => {
  const r = goalProgress({ ...goal, targetAmount: 0 }, [pot], [], rates, TODAY);
  assert.equal(r.pct, 0);
  assert.ok(Number.isFinite(r.saved) && Number.isFinite(r.monthlyRate));
  assert.equal(r.projectedDate, null);
  assert.equal(r.onTrack, false);
});

test('INR account converted into goal currency', () => {
  const inr = { id: 'inr', name: 'INR pot', currency: 'INR', type: 'savings', openingBalance: 1500000 };
  const g = { ...goal, accountIds: ['inr'] };
  const e = { id: 'i', kind: 'income', accountId: 'inr', amount: 300000, currency: 'INR', date: '2026-12-01' };
  const r = goalProgress(g, [inr], [e], rates, TODAY);
  assert.equal(r.saved, 18000);
  assert.equal(r.monthlyRate, 1000);
});

test('deleted and future-dated entries are ignored', () => {
  const entries = [
    inc(30000, '2026-12-01'),
    inc(99999, '2026-12-05', { deletedAt: '2026-12-06T00:00:00Z' }),
    inc(77777, '2027-02-01'),
  ];
  const r = goalProgress(goal, [pot], entries, rates, TODAY);
  assert.equal(r.saved, 150000);
  assert.equal(r.monthlyRate, 10000);
});

test('reached goal past its deadline still reports onTrack (reached)', () => {
  const late = { ...goal, targetDate: '2026-12-31' }; // deadline before TODAY
  const r = goalProgress(late, [{ ...pot, openingBalance: 600000 }], [], rates, TODAY);
  assert.equal(r.pct, 100);
  assert.equal(r.projectedDate, TODAY);
  assert.equal(r.onTrack, true);
  // Not reached and past the deadline: not on track.
  const behind = goalProgress(late, [pot], [inc(30000, '2026-12-01')], rates, TODAY);
  assert.equal(behind.onTrack, false);
});

test('no deadline: on track whenever a projected date exists', () => {
  const open = { ...goal, targetDate: undefined };
  assert.equal(goalProgress(open, [pot], [inc(30000, '2026-12-01')], rates, TODAY).onTrack, true);
  assert.equal(goalProgress(open, [pot], [], rates, TODAY).onTrack, false);
});
