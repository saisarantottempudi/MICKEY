import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homeViewModel } from '../js/ui/home-vm.js';
import { demoData } from '../js/seed-demo.js';
import { netWorth, amountsOwed } from '../js/ledger.js';
import { buildForecast, safeToSpend, safeToSpendDetail } from '../js/forecast.js';
import { convert, FALLBACK_RATES } from '../js/fx.js';
import { addDays } from '../js/format.js';
import { chartGeometry, monotonePath, lowLabelPlacement, VIEW_H } from '../js/ui/chart.js';

const TODAY = '2026-12-14';
const RATES = { GBP_INR: 110, asOf: '2026-12-13', source: 'api', stale: false };

const settings = (o = {}) => ({ displayCurrency: 'GBP', buffer: 0, theme: 'system', rates: RATES, ...o });
const demoState = (o = {}) => ({ ...demoData(TODAY), settings: settings(o) });
const emptyState = (o = {}) => ({ accounts: [], entries: [], rules: [], goals: [], settings: settings(o) });

// Recursively assert every number in a value is finite.
function assertFinite(v, path = 'vm') {
  if (typeof v === 'number') return assert.ok(Number.isFinite(v), `${path} is not finite: ${v}`);
  if (Array.isArray(v)) return v.forEach((x, i) => assertFinite(x, `${path}[${i}]`));
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) assertFinite(x, `${path}.${k}`);
}

test('demo: netWorth equals ledger.netWorth in display currency', () => {
  const s = demoState();
  const vm = homeViewModel(s, TODAY);
  assert.equal(vm.netWorth, netWorth(s.accounts, s.entries, RATES, 'GBP'));
  assert.equal(vm.isEmpty, false);
  assert.equal(vm.ratesStale, false);
});

test('demo: forecast and safeToSpend match the pure functions (with buffer)', () => {
  const s = demoState({ buffer: 50000 });
  const vm = homeViewModel(s, TODAY);
  const fc = buildForecast({ accounts: s.accounts, entries: s.entries, rules: s.rules, rates: RATES, currency: 'GBP', today: TODAY, days: 90, buffer: 50000 });
  assert.deepEqual(vm.forecast, fc);
  assert.equal(vm.forecast.points.length, 91);
  assert.equal(vm.safeToSpend, safeToSpend(fc, 50000));
  assert.equal(vm.safeLowDate, safeToSpendDetail(fc, 50000).lowDate);
  assert.equal(vm.safeBelowBuffer, false);
});

test('demo: owed sorted by dueDate with names, daysUntil and urgency', () => {
  const s = demoState();
  const vm = homeViewModel(s, TODAY);
  const raw = amountsOwed(s.accounts, s.entries, TODAY);
  assert.equal(vm.owed.length, raw.length);
  assert.ok(vm.owed.length >= 3);
  for (let i = 1; i < vm.owed.length; i++) assert.ok(vm.owed[i - 1].dueDate <= vm.owed[i].dueDate);
  for (const o of vm.owed) {
    assert.equal(typeof o.accountName, 'string');
    assert.ok(o.accountName.length > 0);
    assert.equal(o.urgency, o.daysUntil <= 7 ? 'soon' : 'later');
  }
});

test('owed urgency: 7 days is soon, 8 is later, today and overdue are soon', () => {
  const s = emptyState();
  s.accounts = [{
    id: 'pl', name: 'Later Co', type: 'pay_later', currency: 'GBP', openingBalance: -16000,
    instalments: [8, 7, 0, -2].map((n) => ({ amount: 4000, dueDate: addDays(TODAY, n), paid: false })),
  }];
  const vm = homeViewModel(s, TODAY);
  assert.deepEqual(vm.owed.map((o) => [o.daysUntil, o.urgency]), [[-2, 'soon'], [0, 'soon'], [7, 'soon'], [8, 'later']]);
  assert.deepEqual(vm.owed.map((o) => o.accountId), ['pl', 'pl', 'pl', 'pl']);
  assert.equal(vm.owed[0].accountName, 'Later Co');
  assert.equal(vm.owed[0].amount, 4000);
});

test('INR display currency converts net worth, owed and goal-independent figures', () => {
  const s = demoState({ displayCurrency: 'INR' });
  const vm = homeViewModel(s, TODAY);
  assert.equal(vm.netWorth, netWorth(s.accounts, s.entries, RATES, 'INR'));
  const raw = amountsOwed(s.accounts, s.entries, TODAY);
  const byId = new Map(s.accounts.map((a) => [a.id, a]));
  assert.deepEqual(vm.owed.map((o) => o.amount), raw.map((r) => convert(r.amount, byId.get(r.accountId).currency, 'INR', RATES)));
  const gbp = homeViewModel(demoState(), TODAY);
  assert.ok(vm.netWorth > gbp.netWorth * 100);
});

test('empty state: isEmpty, finite numbers everywhere, no goal, nothing owed', () => {
  const vm = homeViewModel(emptyState(), TODAY);
  assert.equal(vm.isEmpty, true);
  assert.equal(vm.netWorth, 0);
  assert.equal(vm.safeToSpend, 0);
  assert.deepEqual(vm.owed, []);
  assert.equal(vm.goal, null);
  assert.equal(vm.forecast.points.length, 91);
  assertFinite(vm);
});

test('empty state with stale fallback rates and missing settings fields is still finite', () => {
  const s = emptyState();
  s.settings = { displayCurrency: 'GBP', rates: FALLBACK_RATES };
  const vm = homeViewModel(s, TODAY);
  assert.equal(vm.ratesStale, true);
  assertFinite(vm);
});

test('ratesStale mirrors settings.rates.stale', () => {
  assert.equal(homeViewModel(demoState({ rates: { ...RATES, stale: true } }), TODAY).ratesStale, true);
  assert.equal(homeViewModel(demoState(), TODAY).ratesStale, false);
});

test('goal is null when there are no goals', () => {
  const s = demoState();
  s.goals = [];
  assert.equal(homeViewModel(s, TODAY).goal, null);
});

test('goal: first live goal by targetDate, progress merged with name/target/currency/date', () => {
  const s = demoState();
  const later = { ...s.goals[0], id: 'g-later', name: 'Later', targetDate: '2030-01-01' };
  const gone = { ...s.goals[0], id: 'g-gone', name: 'Gone', targetDate: '2026-12-20', deletedAt: '2026-12-01T00:00:00Z' };
  s.goals = [later, gone, s.goals[0]];
  const g = homeViewModel(s, TODAY).goal;
  assert.equal(g.name, 'Move fund');
  assert.equal(g.targetAmount, 300000);
  assert.equal(g.currency, 'GBP');
  assert.equal(g.targetDate, s.goals[2].targetDate);
  for (const k of ['saved', 'pct', 'monthlyRate', 'projectedDate', 'onTrack']) assert.ok(k in g, k);
  assert.ok(g.pct > 0 && g.pct <= 100);
});

test('hidden accounts still count toward net worth', () => {
  const s = demoState();
  s.accounts = s.accounts.map((a) => (a.id === 'demo-acc-cash' ? { ...a, hidden: true } : a));
  const vm = homeViewModel(s, TODAY);
  assert.equal(vm.netWorth, netWorth(s.accounts, s.entries, RATES, 'GBP'));
  assert.equal(vm.netWorth, homeViewModel(demoState(), TODAY).netWorth);
});

test('tombstoned accounts and entries are ignored', () => {
  const s = demoState();
  const base = homeViewModel(s, TODAY);
  s.accounts.push({ id: 'dead', name: 'Dead', type: 'current', currency: 'GBP', openingBalance: 999999, deletedAt: 'x' });
  s.entries.push({ id: 'dead-e', kind: 'income', date: TODAY, accountId: 'demo-acc-uk', amount: 777777, currency: 'GBP', deletedAt: 'x' });
  assert.equal(homeViewModel(s, TODAY).netWorth, base.netWorth);
});

test('does not mutate state', () => {
  const s = demoState();
  const snap = JSON.stringify(s);
  homeViewModel(s, TODAY);
  assert.equal(JSON.stringify(s), snap);
});

// ---- forecast chart geometry (pure helpers in js/ui/chart.js)

const pts = (vals) => vals.map((balance, i) => ({ date: addDays(TODAY, i), balance }));
const inBox = (v) => v >= 0 && v <= VIEW_H;

test('chartGeometry: data crossing zero keeps the zero line and buffer band inside the box', () => {
  const g = chartGeometry(pts([100, 50, -20, 30, 80]), { buffer: 40 });
  assert.equal(g.lowIdx, 2);
  assert.ok(inBox(g.zeroY));
  assert.ok(g.bufferY < g.zeroY, 'buffer above zero');
  assert.equal(g.bandBottom, g.zeroY);
  assert.ok(g.xy[2][1] > g.zeroY, 'negative point below zero line');
  assertFinite(g.xy);
});

test('chartGeometry: high-floor data excludes zero (no zero line) and uses the height', () => {
  const g = chartGeometry(pts([900000, 1000000, 1100000, 950000]));
  assert.equal(g.zeroY, null);
  assert.ok(g.lo > 0 && g.lo < 900000);
  const ys = g.xy.map((p) => p[1]);
  assert.ok(Math.max(...ys) - Math.min(...ys) > VIEW_H * 0.6, 'data spans most of the plot');
});

test('chartGeometry: zero included when lowest is under 40% of max', () => {
  const g = chartGeometry(pts([30000, 100000]));
  assert.equal(g.lo, 0);
  assert.ok(inBox(g.zeroY));
});

test('chartGeometry: lowest at the first and at the last point', () => {
  assert.equal(chartGeometry(pts([5, 900, 1000, 950])).lowIdx, 0);
  const g = chartGeometry(pts([1000, 950, 900, 800]));
  assert.equal(g.lowIdx, 3);
  assert.equal(g.zeroY, null);
  assert.ok(inBox(g.xy[3][1]));
});

test('chartGeometry: all-equal non-zero values are finite and inside the box', () => {
  const g = chartGeometry(pts([50000, 50000, 50000]));
  assertFinite(g.xy);
  assert.equal(g.zeroY, null);
  g.xy.forEach(([, y]) => assert.ok(inBox(y)));
  const zeros = chartGeometry(pts([0, 0, 0]));
  assertFinite(zeros.xy);
  assert.ok(inBox(zeros.zeroY));
});

test('chartGeometry: all-negative values keep zero at the top and stay inside the box', () => {
  const g = chartGeometry(pts([-500, -800, -300]));
  assert.equal(g.lowIdx, 1);
  assert.ok(inBox(g.zeroY));
  g.xy.forEach(([, y]) => { assert.ok(inBox(y)); assert.ok(y > g.zeroY); });
});

test('chartGeometry: buffer in range of high-floor data is drawn down to the plot bottom', () => {
  const g = chartGeometry(pts([900000, 1100000]), { buffer: 950000 });
  assert.equal(g.zeroY, null);
  assert.ok(inBox(g.bufferY));
  assert.equal(g.bandBottom, VIEW_H);
  const near = chartGeometry(pts([900000, 1100000]), { buffer: 850000 });
  assert.ok(near.lo <= 850000, 'nearby buffer pulled into the domain');
  const far = chartGeometry(pts([900000, 1100000]), { buffer: 10000 });
  assert.equal(far.bufferY, null, 'far-below buffer is off-chart');
});

test('lowLabelPlacement keeps the label inside the plot at the edges', () => {
  assert.deepEqual(lowLabelPlacement(0, 0.9), { align: 'start', side: 'above' });
  assert.deepEqual(lowLabelPlacement(1, 0.9), { align: 'end', side: 'above' });
  assert.deepEqual(lowLabelPlacement(0.5, 0.1), { align: 'center', side: 'below' });
});

test('monotonePath: valid path, no NaN, handles 0/1/flat points', () => {
  assert.equal(monotonePath([]), '');
  assert.match(monotonePath([[0, 5]]), /^M0,5$/);
  const d = monotonePath([[0, 10], [10, 10], [20, 0], [30, 5]]);
  assert.match(d, /^M0,10C/);
  assert.doesNotMatch(d, /NaN|Infinity/);
});

test('buffer keeps its own currency: £500 shows as ₹55,000 when displaying rupees', () => {
  const vm = homeViewModel(demoState({ displayCurrency: 'INR', buffer: 50000, bufferCurrency: 'GBP' }), TODAY);
  assert.equal(vm.buffer, 50000 * 110);
  const gbp = homeViewModel(demoState({ displayCurrency: 'GBP', buffer: 50000, bufferCurrency: 'GBP' }), TODAY);
  assert.equal(gbp.buffer, 50000);
  // Legacy (no bufferCurrency): read in the display currency.
  assert.equal(homeViewModel(demoState({ displayCurrency: 'INR', buffer: 50000 }), TODAY).buffer, 50000);
});

test('forecastTableRows: weekly samples plus the last day, lowest day included and flagged', async () => {
  const { forecastTableRows } = await import('../js/ui/home-vm.js');
  const pts = Array.from({ length: 20 }, (_, i) => ({ date: `2027-01-${String(i + 1).padStart(2, '0')}`, balance: 1000 - (i === 9 ? 900 : i) }));
  const rows = forecastTableRows(pts, pts[9]);
  assert.deepEqual(rows.map((r) => r.date), ['2027-01-01', '2027-01-08', '2027-01-10', '2027-01-15', '2027-01-20']);
  assert.deepEqual(rows.filter((r) => r.lowest).map((r) => r.date), ['2027-01-10']);
  assert.deepEqual(forecastTableRows([], null), []);
});

// Final review I1: the reviewer's scenario (demo data, today 2027-01-15). Home's figure must pass the
// Can I afford check for today, and one penny more must not.
import { affordFromForm } from '../js/ui/entry-form.js';
test('demo at 2027-01-15: Home safe-to-spend agrees with Can I afford (both seed days, with/without buffer)', () => {
  const T = '2027-01-15';
  for (const seedDay of [TODAY, T]) {
    for (const buffer of [0, 50000]) {
      const s = { ...demoData(seedDay), settings: settings({ buffer }) };
      const vm = homeViewModel(s, T);
      assert.ok(vm.safeToSpend > 0, `safe > 0 for seed ${seedDay} buffer ${buffer}`);
      assert.ok(vm.safeToSpend <= vm.forecast.points[0].balance - buffer, 'never more than today\'s cash minus buffer');
      const text = (m) => (m / 100).toFixed(2);
      const at = (m) => affordFromForm({ amountText: text(m), currency: 'GBP', date: T }, s, T).verdict;
      assert.equal(at(vm.safeToSpend), 'yes');
      assert.notEqual(at(vm.safeToSpend + 1), 'yes');
    }
  }
});

import { safeHelp } from '../js/ui/home.js';
test('Safe to spend now subtext: at the buffer on the low date, today, or already below', () => {
  const T = '2027-01-15';
  const vm = (o) => ({ buffer: 0, safeToSpend: 5000, safeLowDate: '2027-02-01', safeBelowBuffer: false, forecastDays: 90, currency: 'GBP', ...o });
  assert.equal(safeHelp(vm({}), T), 'Spend this today and you’d be at zero on 1 Feb, your lowest point in the next 90 days.');
  assert.equal(safeHelp(vm({ buffer: 10000 }), T), 'Spend this today and you’d be at your buffer on 1 Feb, your lowest point in the next 90 days.');
  assert.equal(safeHelp(vm({ buffer: 10000, safeLowDate: T }), T), 'Spend this today and you’d be at your buffer now; the next 90 days stay at or above it.');
  assert.equal(safeHelp(vm({ buffer: 10000, safeToSpend: 0 }), T), 'Your forecast falls below your £100.00 buffer on 1 Feb.');
  assert.equal(safeHelp(vm({ buffer: 10000, safeToSpend: 0, safeBelowBuffer: true, safeLowDate: T }), T), 'You’re already below your £100.00 buffer today.');
  assert.equal(safeHelp(vm({ safeToSpend: 0, safeBelowBuffer: true, safeLowDate: T }), T), 'You’re already below zero today.');
  assert.equal(safeHelp(vm({ safeToSpend: 0 }), T), 'Your forecast falls below zero on 1 Feb.');
});
