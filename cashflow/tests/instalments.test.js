import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  instalmentSettledBy, earliestUnpaid, setInstalmentPaid, withInstalmentIds, newInstalmentId,
} from '../js/ui/instalments.js';
import { accountFromForm } from '../js/ui/account-form.js';

const pl = {
  id: 'pl', name: 'Demo Pay Later', type: 'pay_later', currency: 'GBP', openingBalance: -12000,
  instalments: [
    { id: 'ia', dueDate: '2027-03-01', amount: 4000, paid: false },
    { id: 'ib', dueDate: '2027-01-01', amount: 4000, paid: true },
    { id: 'ic', dueDate: '2027-02-01', amount: 4000, paid: false },
  ],
};
const inst = pl.instalments[2];
const tx = (o = {}) => ({ kind: 'transfer', accountId: 'cur', toAccountId: 'pl', amount: 4000, currency: 'GBP', date: '2027-01-10', ...o });

test('instalmentSettledBy: exact amount settles', () => {
  assert.equal(instalmentSettledBy(pl, inst, tx()), true);
});
test('instalmentSettledBy: a higher amount settles', () => {
  assert.equal(instalmentSettledBy(pl, inst, tx({ amount: 5000 })), true);
});
test('instalmentSettledBy: a lower amount does not', () => {
  assert.equal(instalmentSettledBy(pl, inst, tx({ amount: 3999 })), false);
});
test('instalmentSettledBy: a different destination does not', () => {
  assert.equal(instalmentSettledBy(pl, inst, tx({ toAccountId: 'card' })), false);
});
test('instalmentSettledBy: a spend (or income) does not', () => {
  assert.equal(instalmentSettledBy(pl, inst, tx({ kind: 'spend', toAccountId: undefined })), false);
  assert.equal(instalmentSettledBy(pl, inst, { ...tx({ kind: 'spend' }) }), false);
  assert.equal(instalmentSettledBy(pl, inst, tx({ kind: 'income' })), false);
});
test('instalmentSettledBy: a different currency counts only through the received amount', () => {
  // INR sent with no received amount: can't be compared, so not settled.
  assert.equal(instalmentSettledBy(pl, inst, tx({ currency: 'INR', amount: 500000 })), false);
  // Cross-currency transfer: toAmount is in the account's currency.
  assert.equal(instalmentSettledBy(pl, inst, tx({ currency: 'INR', amount: 440000, toAmount: 4000 })), true);
  assert.equal(instalmentSettledBy(pl, inst, tx({ currency: 'INR', amount: 440000, toAmount: 3900 })), false);
});
test('instalmentSettledBy: missing pieces are false, never throw', () => {
  assert.equal(instalmentSettledBy(pl, null, tx()), false);
  assert.equal(instalmentSettledBy(null, inst, tx()), false);
  assert.equal(instalmentSettledBy(pl, inst, null), false);
});

test('earliestUnpaid picks the unpaid one due first', () => {
  assert.equal(earliestUnpaid(pl).id, 'ic');
  assert.equal(earliestUnpaid({ instalments: [{ paid: true, dueDate: '2027-01-01', amount: 1 }] }), null);
  assert.equal(earliestUnpaid(null), null);
});

test('setInstalmentPaid: by id, fills missing ids, never mutates', () => {
  const before = JSON.stringify(pl);
  const r = setInstalmentPaid(pl.instalments, { id: 'ic' }, true);
  assert.equal(r.id, 'ic');
  assert.equal(r.instalments.find((i) => i.id === 'ic').paid, true);
  assert.equal(r.instalments.find((i) => i.id === 'ia').paid, false);
  assert.equal(JSON.stringify(pl), before);
  assert.equal(setInstalmentPaid(pl.instalments, { id: 'nope' }, true), null);
});

test('setInstalmentPaid: legacy data without ids matches by index, then date and amount; ids assigned', () => {
  const legacy = [{ dueDate: '2027-01-01', amount: 4000, paid: false }, { dueDate: '2027-02-01', amount: 4000, paid: false }];
  const r = setInstalmentPaid(legacy, { index: 1, dueDate: '2027-02-01', amount: 4000 }, true);
  assert.deepEqual(r.instalments.map((i) => i.paid), [false, true]);
  assert.ok(r.instalments.every((i) => i.id));
  assert.equal(r.instalments[1].id, r.id);
  // Stale index (list reordered): falls back to the first unpaid row with that date and amount.
  const r2 = setInstalmentPaid(legacy, { index: 0, dueDate: '2027-02-01', amount: 4000 }, true);
  assert.deepEqual(r2.instalments.map((i) => i.paid), [false, true]);
});

test('withInstalmentIds keeps existing ids; newInstalmentId is short and varied', () => {
  const out = withInstalmentIds([{ id: 'keep', dueDate: 'x' }, { dueDate: 'y' }]);
  assert.equal(out[0].id, 'keep');
  assert.ok(out[1].id);
  const ids = new Set(Array.from({ length: 200 }, newInstalmentId));
  assert.equal(ids.size, 200);
  assert.ok([...ids].every((id) => id.length <= 12));
});

test('instalment ids are stable across an edit that reorders and changes rows', () => {
  const accounts = [pl];
  const form = {
    type: 'pay_later', name: 'Demo Pay Later', currency: 'GBP',
    instalments: [
      { id: 'ic', dueDate: '2027-04-15', amountText: '45.00' },       // moved later, new amount
      { id: 'ib', dueDate: '2027-01-01', amountText: '40.00', paid: true },
      { id: 'ia', dueDate: '2027-03-01', amountText: '40.00' },
      { dueDate: '2027-05-01', amountText: '10.00' },                  // new row
    ],
  };
  const a = accountFromForm(form, pl, { accounts });
  assert.deepEqual(a.instalments.map((i) => i.dueDate), ['2027-01-01', '2027-03-01', '2027-04-15', '2027-05-01']);
  assert.deepEqual(a.instalments.slice(0, 3).map((i) => i.id), ['ib', 'ia', 'ic']);
  assert.equal(a.instalments.find((i) => i.id === 'ic').amount, 4500);
  const fresh = a.instalments[3].id;
  assert.ok(fresh && !['ia', 'ib', 'ic'].includes(fresh));
  // Marking by id after the reorder hits the edited row, not whatever now sits at its old index.
  const r = setInstalmentPaid(a.instalments, { id: 'ic', index: 2, dueDate: '2027-02-01', amount: 4000 }, true);
  assert.equal(r.instalments.find((i) => i.paid && i.id === 'ic').dueDate, '2027-04-15');
  assert.equal(r.instalments.find((i) => i.id === 'ia').paid, false);
});

// ---------------------------------------------------------------- final review I6: paid is derived
import 'fake-indexeddb/auto';
import { instalmentPaid, effectiveInstalments, amountsOwed } from '../js/ledger.js';
import { markInstalment } from '../js/ui/instalments.js';
import { accountsViewModel } from '../js/ui/accounts-vm.js';
import { homeViewModel } from '../js/ui/home-vm.js';
import { buildForecast } from '../js/forecast.js';
import { validateBackup, syncRecordProblems } from '../js/backup-validate.js';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';

test('instalmentPaid: legacy paid without paidBy stays paid; paidBy needs a live settling entry', () => {
  const e = { id: 'e1', ...tx() };
  const i = (o) => ({ id: 'x', dueDate: '2027-02-01', amount: 4000, ...o });
  assert.equal(instalmentPaid(pl, i({ paid: true }), []), true);
  assert.equal(instalmentPaid(pl, i({ paid: false }), [e]), false);
  assert.equal(instalmentPaid(pl, i({ paid: false, paidBy: 'e1' }), [e]), false);
  assert.equal(instalmentPaid(pl, i({ paid: true, paidBy: 'e1' }), [e]), true);
  assert.equal(instalmentPaid(pl, i({ paid: true, paidBy: 'e1' }), []), false); // transfer gone
  assert.equal(instalmentPaid(pl, i({ paid: true, paidBy: 'e1' }), [{ ...e, deletedAt: 'x' }]), false);
  assert.equal(instalmentPaid(pl, i({ paid: true, paidBy: 'e1' }), [{ ...e, amount: 3999 }]), false);
  const eff = effectiveInstalments({ ...pl, instalments: [i({ paid: true, paidBy: 'e1' })] }, []);
  assert.equal(eff[0].paid, false);
  assert.equal('paidBy' in eff[0], false);
});

test('setInstalmentPaid records paidBy when paid, drops it when unpaid', () => {
  const r = setInstalmentPaid(pl.instalments, { id: 'ic' }, true, 'e9');
  assert.deepEqual(r.instalments.find((x) => x.id === 'ic'), { id: 'ic', dueDate: '2027-02-01', amount: 4000, paid: true, paidBy: 'e9' });
  const u = setInstalmentPaid(r.instalments, { id: 'ic' }, false);
  assert.equal('paidBy' in u.instalments.find((x) => x.id === 'ic'), false);
  const m = setInstalmentPaid(pl.instalments, { id: 'ic' }, true); // manual: no transfer
  assert.equal('paidBy' in m.instalments.find((x) => x.id === 'ic'), false);
});

test('accountFromForm keeps paidBy on a paid instalment', () => {
  const a = accountFromForm({
    type: 'pay_later', name: 'Demo Pay Later', currency: 'GBP',
    instalments: [{ id: 'ia', dueDate: '2027-03-01', amountText: '40', paid: true, paidBy: 'e1' }, { id: 'ib', dueDate: '2027-04-01', amountText: '40', paid: false, paidBy: 'zz' }],
  }, undefined, { accounts: [] });
  assert.equal(a.instalments[0].paidBy, 'e1');
  assert.equal('paidBy' in a.instalments[1], false);
});

test('validators accept paidBy as a string and reject other types', () => {
  const acc = { id: 'pl', name: 'Demo Pay Later', type: 'pay_later', currency: 'GBP', openingBalance: -4000, updatedAt: '2027-01-01T00:00:00.000Z',
    instalments: [{ id: 'ia', dueDate: '2027-03-01', amount: 4000, paid: true, paidBy: 'e1' }] };
  assert.deepEqual(syncRecordProblems('accounts', acc), []);
  assert.notDeepEqual(syncRecordProblems('accounts', { ...acc, instalments: [{ ...acc.instalments[0], paidBy: 5 }] }), []);
  const backup = { app: 'cashflow', version: 1, exportedAt: '2027-01-01T00:00:00.000Z', accounts: [acc], entries: [], rules: [], goals: [], settings: {} };
  assert.doesNotThrow(() => validateBackup(backup));
});

const T = '2027-01-15';
async function payLaterStore() {
  const db = await openDb(`inst-${Math.random()}`);
  const s = await createStore(db);
  await s.setSettings({ displayCurrency: 'GBP', rates: { GBP_INR: 110, asOf: T, source: 'api', stale: false } });
  const cur = await s.addAccount({ name: 'Demo Current', type: 'current', currency: 'GBP', openingBalance: 100000 });
  const acc = await s.addAccount({ name: 'Demo Pay Later', type: 'pay_later', currency: 'GBP', openingBalance: -8000,
    instalments: [{ id: 'ia', dueDate: '2027-01-20', amount: 4000, paid: false }, { id: 'ib', dueDate: '2027-02-20', amount: 4000, paid: false }] });
  return { s, cur, acc };
}
const owedIds = (s) => homeViewModel(s.state, T).owed.map((o) => o.dueDate);
const lowOn = (s, d) => buildForecast({ accounts: s.state.accounts.filter((a) => !a.deletedAt), entries: s.state.entries, rules: [], rates: s.state.settings.rates, currency: 'GBP', today: T }).points.find((p) => p.date === d).balance;

test('pay -> delete the transfer -> owed again (Home, Accounts, forecast); undo the delete -> paid again', async () => {
  const { s, cur, acc } = await payLaterStore();
  const before = lowOn(s, '2027-01-21');
  const e = await s.addEntry({ kind: 'transfer', accountId: cur.id, toAccountId: acc.id, amount: 4000, currency: 'GBP', date: T });
  await markInstalment(s, acc.id, { id: 'ia' }, true, e.id);
  assert.deepEqual(owedIds(s), ['2027-02-20']);
  const row = () => accountsViewModel(s.state, T).groups.flatMap((g) => g.rows).find((r) => r.id === acc.id);
  assert.deepEqual(row().instalments.map((i) => [i.id, i.paid]), [['ib', false], ['ia', true]]);
  assert.equal(lowOn(s, '2027-01-21'), before); // transfer today -4000, due gone +4000

  await s.deleteEntry(e.id);
  assert.deepEqual(owedIds(s), ['2027-01-20', '2027-02-20']);
  assert.deepEqual(row().instalments.map((i) => [i.id, i.paid]), [['ia', false], ['ib', false]]);
  assert.equal(lowOn(s, '2027-01-21'), before);
  assert.equal(amountsOwed(s.state.accounts, s.state.entries, T).length, 2);

  await s.restoreEntry(e.id);
  assert.deepEqual(owedIds(s), ['2027-02-20']);
});

test('edit the paying transfer below the instalment -> owed again; back up -> paid again', async () => {
  const { s, cur, acc } = await payLaterStore();
  const e = await s.addEntry({ kind: 'transfer', accountId: cur.id, toAccountId: acc.id, amount: 4000, currency: 'GBP', date: T });
  await markInstalment(s, acc.id, { id: 'ia' }, true, e.id);
  await s.updateEntry(e.id, { amount: 3000 });
  assert.deepEqual(owedIds(s), ['2027-01-20', '2027-02-20']);
  await s.updateEntry(e.id, { amount: 4000 });
  assert.deepEqual(owedIds(s), ['2027-02-20']);
  // manual mark without a transfer stays paid
  await markInstalment(s, acc.id, { id: 'ib' }, true);
  assert.deepEqual(owedIds(s), []);
});

import { toRow, fromRow } from '../js/sync.js';
test('sync round-trip keeps paidBy (row data is the record; validators accept it)', () => {
  const acc = { id: 'pl', name: 'Demo Pay Later', type: 'pay_later', currency: 'GBP', openingBalance: -4000, updatedAt: '2027-01-01T00:00:00.000Z',
    instalments: [{ id: 'ia', dueDate: '2027-03-01', amount: 4000, paid: true, paidBy: 'e1' }] };
  const back = fromRow(JSON.parse(JSON.stringify(toRow(acc))));
  assert.equal(back.instalments[0].paidBy, 'e1');
  assert.deepEqual(syncRecordProblems('accounts', back), []);
});

// ---------------------------------------------------------------- fix wave 2 (N2): future-dated payments
// The forecast decides instalment paid-ness from entries dated on/before today only. A future payment
// into a pay-later account is an outflow on its own date and is netted against the dues (earliest
// first): due = max(0, owed - future payments), so it is counted exactly once (shared-account model).
const N2T = '2027-01-20';
const n2cur = { id: 'cur', name: 'Demo Current', type: 'current', currency: 'GBP', openingBalance: 100000 };
const n2pl = (paidBy) => ({
  id: 'pl', name: 'Demo Pay Later', type: 'pay_later', currency: 'GBP', openingBalance: -8000,
  instalments: [
    { id: 'ia', dueDate: '2027-01-25', amount: 4000, paid: !!paidBy, ...(paidBy ? { paidBy } : {}) },
    { id: 'ib', dueDate: '2027-02-25', amount: 4000, paid: false },
  ],
});
const pay = (date, amount, id = 'p1') => ({ id, kind: 'transfer', accountId: 'cur', toAccountId: 'pl', amount, currency: 'GBP', date });
const n2fc = (accounts, entries) => buildForecast({ accounts, entries, rules: [], rates: { GBP_INR: 110 }, currency: 'GBP', today: N2T, days: 60 });
const bal = (f, d) => f.points.find((p) => p.date === d).balance;

test('N2 (a): future payment equal to the instalment before its due date is one outflow on its date', () => {
  for (const marked of [true, false]) {
    const f = n2fc([n2cur, n2pl(marked ? 'p1' : null)], [pay('2027-01-22', 4000)]);
    assert.equal(bal(f, '2027-01-21'), 100000);
    assert.equal(bal(f, '2027-01-22'), 96000);
    assert.equal(bal(f, '2027-01-25'), 96000);
    assert.equal(bal(f, '2027-02-25'), 92000);
  }
});

test('N2 (b): a payment after the due date: netted, the outflow lands on the payment date', () => {
  const f = n2fc([n2cur, n2pl('p1')], [pay('2027-01-28', 4000)]);
  assert.equal(bal(f, '2027-01-25'), 100000);
  assert.equal(bal(f, '2027-01-28'), 96000);
  assert.equal(bal(f, '2027-02-25'), 92000);
});

test('N2 (c): partial payment reduces the due; (d) no payment: due on its date', () => {
  const c = n2fc([n2cur, n2pl(null)], [pay('2027-01-22', 2500)]);
  assert.equal(bal(c, '2027-01-22'), 97500);
  assert.equal(bal(c, '2027-01-25'), 96000);
  assert.equal(bal(c, '2027-02-25'), 92000);
  const d = n2fc([n2cur, n2pl(null)], []);
  assert.equal(bal(d, '2027-01-24'), 100000);
  assert.equal(bal(d, '2027-01-25'), 96000);
  // a payment already made (dated today or earlier) settles it: no due, no extra outflow
  const past = n2fc([n2cur, n2pl('p1')], [pay(N2T, 4000)]);
  assert.equal(bal(past, N2T), 96000);
  assert.equal(bal(past, '2027-01-25'), 96000);
  assert.equal(bal(past, '2027-02-25'), 92000);
});

test('N2 (e): Home owed list and Accounts keep it owed until the payment date arrives', () => {
  const st = (today) => ({ accounts: [n2cur, n2pl('p1')], entries: [pay('2027-01-22', 4000)], rules: [], goals: [],
    settings: { displayCurrency: 'GBP', rates: { GBP_INR: 110, asOf: today, source: 'api', stale: false } } });
  const owed = (t) => homeViewModel(st(t), t).owed.map((o) => o.dueDate);
  const row = (t) => accountsViewModel(st(t), t).groups.flatMap((g) => g.rows).find((r) => r.id === 'pl');
  assert.deepEqual(owed(N2T), ['2027-01-25', '2027-02-25']);
  assert.deepEqual(row(N2T).instalments.filter((i) => !i.paid).map((i) => i.id), ['ia', 'ib']);
  assert.equal(row(N2T).balance, -8000);
  assert.deepEqual(owed('2027-01-22'), ['2027-02-25']);
  assert.deepEqual(row('2027-01-22').instalments.filter((i) => !i.paid).map((i) => i.id), ['ib']);
  assert.equal(row('2027-01-22').balance, -4000);
});

test('fix wave 2: saving a pay-later account keeps live payment links; opening moves only by effective unpaid change', () => {
  const existing = { id: 'pl', name: 'Demo Pay Later', type: 'pay_later', currency: 'GBP', openingBalance: -8000,
    instalments: [{ id: 'ia', dueDate: '2027-03-01', amount: 4000, paid: true, paidBy: 'e1' }, { id: 'ib', dueDate: '2027-04-01', amount: 4000, paid: false }] };
  // the paying transfer was edited down to 3000: effectively unpaid, but the link must survive a save
  const entries = [{ id: 'e1', kind: 'transfer', accountId: 'cur', toAccountId: 'pl', amount: 3000, currency: 'GBP', date: '2027-01-10' }];
  const isPaid = (i) => instalmentPaid(existing, i, entries);
  const form = { type: 'pay_later', name: 'Demo Pay Later', currency: 'GBP',
    instalments: [{ id: 'ia', dueDate: '2027-03-01', amountText: '40', paid: true, paidBy: 'e1' }, { id: 'ib', dueDate: '2027-04-01', amountText: '40', paid: false }] };
  const a = accountFromForm(form, existing, { accounts: [], isPaid });
  assert.deepEqual(a.instalments[0], { id: 'ia', dueDate: '2027-03-01', amount: 4000, paid: true, paidBy: 'e1' });
  assert.equal(a.openingBalance, -8000); // nothing edited: no shift
  // editing the (effectively unpaid) linked instalment down to 30: the debt is 1000 less; the 3000 payment
  // already in the balance now settles it (balance -7000 + 3000 = -4000 = the 40 still owed)
  const b = accountFromForm({ ...form, instalments: [{ ...form.instalments[0], amountText: '30' }, form.instalments[1]] }, existing, { accounts: [], isPaid });
  assert.equal(b.openingBalance, -7000);
  assert.equal(b.instalments[0].paidBy, 'e1');
});
