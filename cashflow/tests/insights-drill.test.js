// Cross-screen check: every Insights category row drills down to Activity with the same figure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insightsViewModel, PERIODS, periodRange } from '../js/ui/insights-vm.js';
import { transactionsViewModel } from '../js/ui/txn-vm.js';
import { demoData } from '../js/seed-demo.js';

const TODAY = '2027-01-20';
const rates = { GBP_INR: 100, asOf: TODAY, source: 'api', stale: false };

function state() {
  const d = demoData(TODAY);
  const uk = d.accounts.find((a) => a.currency === 'GBP').id;
  const inr = d.accounts.find((a) => a.currency === 'INR').id;
  const extra = [
    { id: 'o1', kind: 'spend', accountId: uk, currency: 'GBP', amount: 500, categoryId: 'custom-deleted', date: '2027-01-05' },
    { id: 'o2', kind: 'spend', accountId: uk, currency: 'GBP', amount: 300, categoryId: 'other', date: '2027-01-06' },
    { id: 'o3', kind: 'spend', accountId: inr, currency: 'INR', amount: 12345, date: '2027-01-07' }, // no category at all
    { id: 'o4', kind: 'income', accountId: uk, currency: 'GBP', amount: 900, categoryId: 'other', date: '2027-01-08' }, // income:other
    { id: 'o5', kind: 'income', accountId: uk, currency: 'GBP', amount: 700, categoryId: 'groceries', date: '2027-01-09' }, // income, odd id
    { id: 'o6', kind: 'spend', accountId: uk, currency: 'GBP', amount: 4200, categoryId: 'custom-pets', date: '2026-12-12' },
  ];
  return {
    accounts: d.accounts, entries: [...d.entries, ...extra], rules: d.rules, goals: d.goals,
    settings: { displayCurrency: 'GBP', rates, categories: { custom: [{ id: 'custom-pets', label: 'Pets', icon: '★' }], labels: {}, hidden: [] } },
  };
}

test('Insights category amount equals minus the Activity net for the same drill-down, for every row and period', () => {
  const st = state();
  for (const p of PERIODS) {
    const iv = insightsViewModel(st, { period: p.id }, TODAY);
    const r = periodRange(p.id, TODAY);
    const to = r.to > TODAY ? TODAY : r.to;
    assert.ok(iv.allCategories.length > 0, p.id);
    for (const c of iv.allCategories) {
      const tv = transactionsViewModel(st, { kind: 'spend', categoryId: c.categoryId, from: r.from, to }, TODAY);
      assert.equal(-tv.summary.net, c.amount, `${p.id} ${c.categoryId}`);
    }
  }
});

test('Other drill-down includes orphan and uncategorised spends, never income:other', () => {
  const st = state();
  const iv = insightsViewModel(st, { period: 'this-month' }, TODAY);
  const other = iv.allCategories.find((c) => c.categoryId === 'other');
  assert.equal(other.amount, 500 + 300 + 123); // INR 12345 paise at 100 = 123 pence
  const tv = transactionsViewModel(st, { kind: 'spend', categoryId: 'other', from: '2027-01-01', to: TODAY }, TODAY);
  assert.deepEqual(tv.groups.flatMap((g) => g.rows.map((x) => x.id)).sort(), ['o1', 'o2', 'o3']);
});
