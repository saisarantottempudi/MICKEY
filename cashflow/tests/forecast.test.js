import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildForecast, canAfford, safeToSpend, safeToSpendDetail } from '../js/forecast.js';
import { addDays } from '../js/format.js';

const rates = { GBP_INR: 110 };
const TODAY = '2027-01-10';
const cur = { id: 'cur', name: 'Current', type: 'current', currency: 'GBP', openingBalance: 100000 };
const card = { id: 'card', name: 'Card', type: 'credit_card', currency: 'GBP', openingBalance: -42000, dueDay: 20 };
const salary = {
  id: 'sal', kind: 'income', accountId: 'cur', amount: 250000, currency: 'GBP',
  frequency: 'monthly', dayOfMonth: 25, startDate: '2027-01-25', categoryId: 'salary',
};
const payTomorrow = {
  id: 'pay1', kind: 'income', accountId: 'cur', amount: 280000, currency: 'GBP',
  frequency: 'monthly', dayOfMonth: 11, startDate: '2027-01-11', categoryId: 'salary',
};
const base = () => ({ accounts: [cur, card], entries: [], rules: [salary], rates, currency: 'GBP', today: TODAY });
const at = (f, date) => f.points.find((p) => p.date === date).balance;
const flat = (accounts, entries = [], rules = []) => ({ accounts, entries, rules, rates, currency: 'GBP', today: TODAY });

test('brief scenario: salary, card due, 91 points', () => {
  const f = buildForecast(base());
  assert.equal(f.points.length, 91);
  assert.equal(f.points[0].date, TODAY);
  assert.equal(f.points[90].date, addDays(TODAY, 90));
  assert.equal(at(f, '2027-01-19'), 100000);
  assert.equal(at(f, '2027-01-20'), 58000);
  assert.equal(at(f, '2027-01-25'), 308000);
  assert.deepEqual(f.lowest, { date: '2027-01-20', balance: 58000 });
  assert.equal(f.estimated, false);
});

test('canAfford: unaffordable purchase reports shortfall', () => {
  const r = canAfford(base(), { amount: 70000, currency: 'GBP', date: '2027-01-15' });
  assert.equal(r.affordable, false);
  assert.equal(r.shortfall, 12000);
  assert.equal(r.lowest.balance, -12000);
  assert.equal(r.breachesBuffer, false);
});

test('canAfford: affordable purchase', () => {
  const r = canAfford(base(), { amount: 20000, currency: 'GBP', date: '2027-01-15' });
  assert.equal(r.affordable, true);
  assert.equal(r.shortfall, 0);
  assert.deepEqual(r.lowest, { date: '2027-01-20', balance: 38000 });
  assert.equal(r.breachesBuffer, false);
});

test('canAfford: breachesBuffer when affordable but lowest < buffer', () => {
  const r = canAfford({ ...base(), buffer: 50000 }, { amount: 20000, currency: 'GBP', date: '2027-01-15' });
  assert.equal(r.affordable, true);
  assert.equal(r.breachesBuffer, true);
});

test('history: 90 days of groceries totalling 90000 drops 1000/day, estimated', () => {
  const entries = [];
  for (let i = 0; i < 90; i++) {
    entries.push({ id: `g${i}`, kind: 'spend', date: addDays(TODAY, -i), accountId: 'cur', amount: 1000, currency: 'GBP', categoryId: 'groceries' });
  }
  const f = buildForecast(flat([cur], entries));
  assert.equal(f.estimated, true);
  assert.equal(f.points[0].balance, 10000);
  for (let i = 1; i <= 90; i++) assert.equal(f.points[i].balance, 10000 - 1000 * i);
});

test('empty app: 91 points all 0, no NaN', () => {
  const f = buildForecast({ accounts: [], entries: [], rules: [], rates, currency: 'GBP', today: TODAY });
  assert.equal(f.points.length, 91);
  for (const p of f.points) assert.equal(p.balance, 0);
  assert.deepEqual(f.lowest, { date: TODAY, balance: 0 });
  assert.equal(f.estimated, false);
});

test('INR account converts into GBP forecast', () => {
  const inr = { id: 'inr', name: 'SB', type: 'savings', currency: 'INR', openingBalance: 11000000 };
  const f = buildForecast(flat([inr]));
  assert.equal(f.points[0].balance, 100000);
  assert.equal(f.points[90].balance, 100000);
});

test('future-dated entry applied on its date', () => {
  const e = { id: 'f1', kind: 'spend', date: '2027-01-15', accountId: 'cur', amount: 30000, currency: 'GBP', categoryId: 'shopping' };
  const f = buildForecast(flat([cur], [e]));
  assert.equal(f.points[0].balance, 100000);
  assert.equal(at(f, '2027-01-14'), 100000);
  assert.equal(at(f, '2027-01-15'), 70000);
  assert.equal(f.estimated, false);
});

test('variable spend excludes recurringId entries; deleted/projected ignored', () => {
  const entries = [
    { id: 'a', kind: 'spend', date: '2027-01-01', accountId: 'cur', amount: 9000, currency: 'GBP', recurringId: 'r1' },
    { id: 'b', kind: 'spend', date: '2027-01-02', accountId: 'cur', amount: 5000, currency: 'GBP', deletedAt: 1 },
    { id: 'c', kind: 'spend', date: '2027-01-03', accountId: 'cur', amount: 5000, currency: 'GBP', projected: true },
  ];
  const f = buildForecast(flat([cur], entries));
  assert.equal(f.estimated, false);
  assert.equal(f.points[0].balance, 91000);
  assert.equal(f.points[90].balance, 91000);
});

test('overdue pay-later instalment applied on first forecast day; out-of-horizon ignored', () => {
  const pl = {
    id: 'pl', name: 'PayLater', type: 'pay_later', currency: 'GBP', openingBalance: -19000,
    instalments: [{ dueDate: '2027-01-05', amount: 9500 }, { dueDate: '2027-06-05', amount: 9500 }],
  };
  const f = buildForecast(flat([cur, pl]));
  assert.equal(f.points[0].balance, 100000);
  assert.equal(f.points[1].balance, 90500);
  assert.equal(f.points[90].balance, 90500);
});

test('transfer between two spendable accounts leaves total unchanged', () => {
  const sav = { id: 'sav', name: 'Savings', type: 'savings', currency: 'GBP', openingBalance: 0 };
  const e = { id: 't', kind: 'transfer', date: '2027-01-12', accountId: 'cur', toAccountId: 'sav', amount: 40000, currency: 'GBP' };
  const rule = { id: 'r', kind: 'transfer', accountId: 'cur', toAccountId: 'sav', amount: 1000, currency: 'GBP', frequency: 'weekly', startDate: '2027-01-11' };
  const f = buildForecast(flat([cur, sav], [e], [rule]));
  for (const p of f.points) assert.equal(p.balance, 100000);
});

test('canAfford does not mutate input and extends horizon for a far date', () => {
  const input = base();
  const snapshot = structuredClone(input);
  const r = canAfford(input, { amount: 400000, currency: 'GBP', date: '2027-07-01' });
  assert.deepEqual(input, snapshot);
  // By 2027-07-01 (beyond the 90-day horizon): 100000 - 42000 + 6 salaries (Jan..Jun) * 250000
  // = 1558000. Minus 400000 stays positive, so the lowest is still the card due on 2027-01-20.
  assert.deepEqual(r.lowest, { date: '2027-01-20', balance: 58000 });
  assert.equal(r.affordable, true);
  const r2 = canAfford(input, { amount: 1600000, currency: 'GBP', date: '2027-07-01' });
  assert.equal(r2.affordable, false);
  assert.deepEqual(r2.lowest, { date: '2027-07-01', balance: -42000 });
  assert.equal(r2.shortfall, 42000);
});

test('canAfford converts INR purchase into display currency', () => {
  const r = canAfford(base(), { amount: 7700000, currency: 'INR', date: '2027-01-15' });
  assert.equal(r.shortfall, 12000);
});

test('safeToSpend: lowest over the full horizon minus buffer, floored at 0', () => {
  const f = buildForecast(base());
  // Whole 90-day horizon: min is 58000 on 2027-01-20 (later months only add salary).
  assert.equal(safeToSpend(f, 10000), 48000);
  assert.equal(safeToSpend(f, 0), 58000);
  assert.equal(safeToSpend(f, 100000), 0);
  assert.deepEqual(safeToSpendDetail(f, 10000), { amount: 48000, lowDate: '2027-01-20', belowBuffer: false });
  // A low point beyond month end still counts (was month-end only before the final review).
  const g = buildForecast({ ...flat([cur], [{ id: 'x', kind: 'spend', accountId: 'cur', amount: 90000, currency: 'GBP', date: '2027-03-05', categoryId: 'other' }]) });
  assert.equal(safeToSpend(g, 0), 10000);
  assert.equal(safeToSpendDetail(g, 0).lowDate, '2027-03-05');
});

test('safeToSpend: today below the buffer means nothing is safe; flat forecast has no low date ahead', () => {
  const f = buildForecast(flat([{ ...cur, openingBalance: 5000 }], [], [salary]));
  assert.equal(safeToSpend(f, 6000), 0);
  assert.equal(safeToSpend(f, 0), 5000);
  const flatF = buildForecast(flat([cur]));
  assert.deepEqual(safeToSpendDetail(flatF, 0), { amount: 100000, lowDate: TODAY, belowBuffer: false }); // flat: low point is today
  assert.deepEqual(safeToSpendDetail({ points: [] }, 0), { amount: 0, lowDate: null, belowBuffer: false });
});

// Single source of truth (final review I1): Home's figure is exactly the largest purchase today
// that Can I afford calls "yes" (no shortfall, buffer kept).
test('property: canAfford(today, safeToSpend) is yes and safeToSpend + 1 is not', () => {
  const sp = (date, amount) => ({ id: `s${date}`, kind: 'spend', accountId: 'cur', amount, currency: 'GBP', date, categoryId: 'other' });
  const hist = (n) => Array.from({ length: n }, (_, i) => sp(addDays(TODAY, -i - 1), 1234 + i * 7));
  const scenarios = [
    [base(), 0], [base(), 10000], [base(), 57999],
    [flat([cur]), 0], [flat([cur]), 25000],
    [flat([cur, card], [sp('2027-03-01', 70000)], [salary]), 5000],
    [flat([cur, card], hist(40), [salary]), 0],
    [flat([cur, card], hist(40), [salary]), 30000],
    [flat([{ ...cur, openingBalance: 20000 }], [sp('2027-02-01', 15000)]), 1000],
    // fix wave 2 (N1): income tomorrow must not make today's cash look bigger
    [flat([{ ...cur, openingBalance: 10000 }], [], [payTomorrow]), 0],
    [flat([{ ...cur, openingBalance: 10000 }], [], [payTomorrow]), 4000],
    [flat([{ ...cur, openingBalance: 10000 }, card], hist(20), [payTomorrow]), 2000],
    [flat([cur, card], [], [payTomorrow, salary]), 0],
    [flat([{ ...cur, openingBalance: 5000 }], [], [payTomorrow]), 6000], // today below buffer
    [flat([cur, card], [sp(addDays(TODAY, 1), 99000)], [salary]), 0],
    [flat([cur], hist(90), []), 12345],
    [flat([{ ...cur, openingBalance: 300000 }, card], [sp('2027-04-01', 280000)], [salary]), 0],
  ];
  let checked = 0;
  const skipped = [];
  for (const [input, buffer] of scenarios) {
    const inp = { ...input, buffer, days: 90 };
    const s = safeToSpend(buildForecast(inp), buffer);
    const ok = (amount) => {
      const r = canAfford(inp, { amount, currency: 'GBP', date: TODAY });
      return r.affordable && !r.breachesBuffer;
    };
    if (s > 0) assert.equal(ok(s), true, `yes at ${s} (buffer ${buffer})`);
    else skipped.push(buffer);
    assert.equal(ok(s + 1), false, `not yes at ${s + 1} (buffer ${buffer})`);
    checked++;
  }
  assert.equal(checked, 17);
  assert.ok(skipped.length < 8, `safe to spend 0 in too many scenarios: buffers ${skipped}`);
});

test('N1: £100 today and a £2,800 salary tomorrow: safe to spend is at most today\'s cash minus buffer', () => {
  for (const buffer of [0, 2500]) {
    const inp = { ...flat([{ ...cur, openingBalance: 10000 }], [], [payTomorrow]), buffer, days: 90 };
    const f = buildForecast(inp);
    const d = safeToSpendDetail(f, buffer);
    assert.equal(d.amount, 10000 - buffer);
    assert.ok(d.amount <= f.points[0].balance - buffer);
    assert.equal(d.lowDate, TODAY); // the low point is today itself
    // a purchase today lowers today's balance; dated tomorrow it uses its own day (after the salary)
    assert.equal(canAfford(inp, { amount: 10001, currency: 'GBP', date: TODAY }).affordable, false);
    assert.equal(canAfford(inp, { amount: 10001, currency: 'GBP', date: addDays(TODAY, 1) }).affordable, true);
  }
  const below = safeToSpendDetail(buildForecast(flat([{ ...cur, openingBalance: 5000 }], [], [payTomorrow])), 6000);
  assert.deepEqual(below, { amount: 0, lowDate: TODAY, belowBuffer: true });
});
