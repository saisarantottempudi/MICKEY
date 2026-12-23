import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entriesAsOf, netWorth } from '../js/ledger.js';
import { homeViewModel } from '../js/ui/home-vm.js';
import { accountsViewModel } from '../js/ui/accounts-vm.js';
import { demoData } from '../js/seed-demo.js';
import { convert } from '../js/fx.js';

const TODAY = '2026-12-14';
const RATES = { GBP_INR: 110, asOf: '2026-12-13', source: 'api', stale: false };

test('entriesAsOf keeps live entries dated on or before today only', () => {
  const es = [
    { id: 'a', date: '2026-12-13' }, { id: 'b', date: '2026-12-14' }, { id: 'c', date: '2026-12-15' },
    { id: 'd', date: '2026-12-01', deletedAt: 'x' }, { id: 'e', date: '2026-12-01', projected: true }, null,
  ];
  assert.deepEqual(entriesAsOf(es, TODAY).map((e) => e.id), ['a', 'b']);
  assert.deepEqual(entriesAsOf(undefined, TODAY), []);
});

function stateWithFuture(displayCurrency) {
  const d = demoData(TODAY);
  const cur = d.accounts.find((a) => a.type === 'current' && a.currency === 'GBP');
  const card = d.accounts.find((a) => a.type === 'credit_card');
  const future = [
    { id: 'f1', kind: 'spend', date: '2026-12-20', accountId: cur.id, amount: 77700, currency: 'GBP', categoryId: 'shopping', updatedAt: 'z' },
    { id: 'f2', kind: 'spend', date: '2026-12-18', accountId: card.id, amount: 12345, currency: card.currency, categoryId: 'shopping', updatedAt: 'z' },
  ];
  return { state: { ...d, entries: [...d.entries, ...future], settings: { displayCurrency, buffer: 0, rates: RATES } }, cur, card };
}

for (const currency of ['GBP', 'INR']) {
  test(`Home and Accounts agree on net worth and card dues with future-dated entries (${currency})`, () => {
    const { state, card } = stateWithFuture(currency);
    const home = homeViewModel(state, TODAY);
    const acc = accountsViewModel(state, TODAY);
    assert.equal(home.netWorth, acc.total);
    // The future entries are not in "now" figures.
    const nowOnly = { ...state, entries: entriesAsOf(state.entries, TODAY) };
    assert.equal(home.netWorth, netWorth(state.accounts, nowOnly.entries, RATES, currency));
    assert.equal(home.netWorth, homeViewModel(nowOnly, TODAY).netWorth);
    // Card due: Accounts row (native) equals Home owed (converted) for the same card.
    const row = acc.groups.flatMap((g) => g.rows).find((r) => r.id === card.id);
    const homeOwed = home.owed.filter((o) => o.accountId === card.id);
    assert.equal(homeOwed.length, row.dueAmount ? 1 : 0);
    if (row.dueAmount) {
      assert.equal(homeOwed[0].amount, convert(row.dueAmount, row.currency, currency, RATES));
      assert.equal(homeOwed[0].dueDate, row.dueDate);
    }
  });
}

test('the forecast still applies a future-dated entry on its date, once', () => {
  const { state } = stateWithFuture('GBP');
  const base = { ...state, entries: state.entries.filter((e) => e.id !== 'f1') };
  const withF = homeViewModel(state, TODAY).forecast.points;
  const without = homeViewModel(base, TODAY).forecast.points;
  const at = (pts, date) => pts.find((p) => p.date === date).balance;
  assert.equal(at(withF, '2026-12-19'), at(without, '2026-12-19'));
  assert.equal(at(withF, '2026-12-20'), at(without, '2026-12-20') - 77700);
  assert.equal(at(withF, '2027-01-10'), at(without, '2027-01-10') - 77700);
});
