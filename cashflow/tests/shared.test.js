// Task 15: Splitwise-style "shared" account (either-way balance). Demo-style data only.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_TYPES, isSpendable, isLiability } from '../js/models.js';
import { accountFromForm, editPatch, ACCOUNT_TYPE_INFO } from '../js/ui/account-form.js';
import { accountBalance, netWorth, amountsOwed } from '../js/ledger.js';
import { buildForecast, safeToSpend } from '../js/forecast.js';
import { entryFromForm, defaultAccountId } from '../js/ui/entry-form.js';
import { equalShare, splitEntries, splitFromForm, splitPartner, sharedStatus, settleUpPlan, splitUndoIds, settleByToClear, SPLIT_GROUP_MAX } from '../js/split.js';
import { splitHelp, sharedFlowHelp, PEOPLE_HELP } from '../js/ui/split-panel.js';
import { eligibleAccounts } from '../js/ui/goals-vm.js';
import { accountsViewModel, balanceLabel, GROUPS } from '../js/ui/accounts-vm.js';
import { homeViewModel } from '../js/ui/home-vm.js';
import { insightsViewModel } from '../js/ui/insights-vm.js';
import { validateBackup, syncRecordProblems } from '../js/backup-validate.js';
import { demoData } from '../js/seed-demo.js';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';

const TODAY = '2027-01-20';
const rates = { GBP_INR: 100, asOf: TODAY, source: 'api', stale: false };
const cur = { id: 'cur', name: 'Demo Current', type: 'current', currency: 'GBP', openingBalance: 100000 };
const flat = { id: 'flat', name: 'Demo Flat Share', type: 'shared', currency: 'GBP', openingBalance: 0 };
const throwsField = (fn, field, re) => assert.throws(fn, (e) => {
  assert.equal(e.field, field, e.message);
  if (re) assert.match(e.message, re);
  return true;
});

// ---------------------------------------------------------------- models
test('shared is a known type, never spendable (even with a spendable flag), not a liability', () => {
  assert.ok(ACCOUNT_TYPES.includes('shared'));
  assert.equal(isSpendable(flat), false);
  assert.equal(isSpendable({ ...flat, spendable: true }), false);
  assert.equal(isLiability(flat), false);
  const info = ACCOUNT_TYPE_INFO.find((t) => t.type === 'shared');
  assert.equal(info.description, 'Money you split with others — positive means they owe you');
  assert.ok(info.icon);
});

// ---------------------------------------------------------------- account form
const form = (o = {}) => ({ type: 'shared', name: 'Demo Flat Share', currency: 'GBP', openingText: '', ...o });

test('accountFromForm shared: direction + positive amount gives a signed opening balance', () => {
  assert.equal(accountFromForm(form({ openingText: '42.00', direction: 'owed' }), null, { accounts: [cur] }).openingBalance, 4200);
  assert.equal(accountFromForm(form({ openingText: '18.50', direction: 'owe' }), null, { accounts: [cur] }).openingBalance, -1850);
  // Direction defaults to "they owe me"; blank / zero is settled and never stored as -0.
  assert.equal(accountFromForm(form({ openingText: '5' }), null, {}).openingBalance, 500);
  const zero = accountFromForm(form({ openingText: '0', direction: 'owe' }), null, {}).openingBalance;
  assert.ok(Object.is(zero, 0));
  assert.equal(accountFromForm(form({ openingText: '₹1,00,000', currency: 'INR', direction: 'owe' }), null, {}).openingBalance, -10000000);
});

test('accountFromForm shared: rejects minus sign, bad direction, comma decimal; other types still reject negatives', () => {
  throwsField(() => accountFromForm(form({ openingText: '-5' }), null, {}), 'opening', /I owe them/);
  throwsField(() => accountFromForm(form({ openingText: '5', direction: 'sideways' }), null, {}), 'direction');
  throwsField(() => accountFromForm(form({ openingText: '12,50' }), null, {}), 'opening', /point/);
  throwsField(() => accountFromForm({ ...form({ openingText: '-5' }), type: 'current' }, null, {}), 'opening');
  // direction is ignored for other types
  assert.equal(accountFromForm({ ...form({ openingText: '5', direction: 'owe' }), type: 'current' }, null, {}).openingBalance, 500);
});

test('accountFromForm shared: optional settle-by date, validated; cleared on edit when blank', () => {
  const a = accountFromForm(form({ openingText: '10', direction: 'owe', settleBy: '2027-02-01' }), null, {});
  assert.equal(a.settleBy, '2027-02-01');
  assert.equal('settleBy' in accountFromForm(form(), null, {}), false);
  throwsField(() => accountFromForm(form({ settleBy: '2027-02-30' }), null, {}), 'settleBy');
  // settleBy belongs to shared only
  assert.equal('settleBy' in accountFromForm({ ...form({ settleBy: '2027-02-01' }), type: 'cash' }, null, {}), false);
  const patch = editPatch(accountFromForm(form(), null, {}));
  assert.ok('settleBy' in patch && patch.settleBy === undefined);
});

// ---------------------------------------------------------------- ledger / net worth / forecast
const E = (o) => ({ id: `e${Math.random()}`, date: '2027-01-10', currency: 'GBP', ...o });

test('shared balance: transfers in raise it (they owe you), spend lowers it (you owe), can go negative', () => {
  const entries = [
    E({ kind: 'transfer', accountId: 'cur', toAccountId: 'flat', amount: 6000 }),
    E({ kind: 'spend', accountId: 'flat', amount: 9000, categoryId: 'bills-utilities' }),
  ];
  assert.equal(accountBalance(flat, entries), -3000);
  assert.equal(accountBalance({ ...flat, openingBalance: -500 }, []), -500);
});

test('netWorth counts the signed shared balance (positive adds, negative subtracts)', () => {
  assert.equal(netWorth([cur, { ...flat, openingBalance: 4200 }], [], rates, 'GBP'), 104200);
  assert.equal(netWorth([cur, { ...flat, openingBalance: -1850 }], [], rates, 'GBP'), 98150);
  assert.equal(netWorth([cur, { ...flat, currency: 'INR', openingBalance: -10000 }], [], rates, 'GBP'), 99900);
});

test('amountsOwed: negative shared balance is a due only with a settle-by date; positive never', () => {
  assert.deepEqual(amountsOwed([{ ...flat, openingBalance: -1850 }], [], TODAY), []);
  assert.deepEqual(amountsOwed([{ ...flat, openingBalance: -1850, settleBy: '2027-01-25' }], [], TODAY),
    [{ accountId: 'flat', amount: 1850, dueDate: '2027-01-25' }]);
  assert.deepEqual(amountsOwed([{ ...flat, openingBalance: 1850, settleBy: '2027-01-25' }], [], TODAY), []);
});

// Settle-by model (fix round 1, ruling 4): a negative shared balance WITH a settle-by date is a real due.
// It comes off the forecast on its date. Future transfers from cash into that shared account count on
// their own date and are netted against the due (due = max(0, owed - those transfers)), so a settle-up
// is never counted twice. Credit cards instead ignore transfers into them (whole balance due on the due
// day); for a shared account the netted model keeps the cash timing right when you settle early.
const fc = (accounts, entries = [], days = 30) => buildForecast({ accounts, entries, rules: [], rates, currency: 'GBP', today: TODAY, days });
const at = (f, d) => f.points.find((p) => p.date === d).balance;
const owing = { ...flat, openingBalance: -5000, settleBy: '2027-01-25' };

test('forecast (a): shared due with settle-by comes off on its date and lowers safeToSpend', () => {
  const f = fc([cur, owing]);
  assert.equal(at(f, '2027-01-24'), 100000);
  assert.equal(at(f, '2027-01-25'), 95000);
  assert.equal(safeToSpend(f), 95000);
  // overdue settle-by lands on the first forecast day
  assert.equal(at(fc([cur, { ...owing, settleBy: '2027-01-02' }]), '2027-01-21'), 95000);
});

test('forecast (b): a future settle-up equal to the due is one outflow, on the settle-up date', () => {
  const f = fc([cur, owing], [E({ kind: 'transfer', date: '2027-01-22', accountId: 'cur', toAccountId: 'flat', amount: 5000 })]);
  assert.equal(at(f, '2027-01-21'), 100000);
  assert.equal(at(f, '2027-01-22'), 95000);
  assert.equal(at(f, '2027-01-25'), 95000);
  assert.equal(at(f, '2027-02-19'), 95000);
  // a settle-up later than the settle-by date is netted too (no double count)
  const late = fc([cur, owing], [E({ kind: 'transfer', date: '2027-01-28', accountId: 'cur', toAccountId: 'flat', amount: 5000 })]);
  assert.equal(at(late, '2027-01-25'), 100000);
  assert.equal(at(late, '2027-01-28'), 95000);
});

test('forecast (c): a partial future settle-up reduces the due; overpaying is lending, never a negative due', () => {
  const f = fc([cur, owing], [E({ kind: 'transfer', date: '2027-01-22', accountId: 'cur', toAccountId: 'flat', amount: 2000 })]);
  assert.equal(at(f, '2027-01-22'), 98000);
  assert.equal(at(f, '2027-01-25'), 95000);
  const over = fc([cur, owing], [E({ kind: 'transfer', date: '2027-01-22', accountId: 'cur', toAccountId: 'flat', amount: 7000 })]);
  assert.equal(at(over, '2027-01-22'), 93000);
  assert.equal(at(over, '2027-01-25'), 93000);
});

test('forecast (d): positive shared balance or no settle-by date has no effect on safeToSpend', () => {
  const base = fc([cur]);
  assert.deepEqual(fc([cur, { ...flat, openingBalance: 50000, settleBy: '2027-01-25' }]).points, base.points);
  assert.deepEqual(fc([cur, { ...flat, openingBalance: -50000 }]).points, base.points);
  assert.equal(safeToSpend(fc([cur, { ...flat, openingBalance: -50000 }])), 100000);
  // a due on a GBP shared account is converted for an INR display currency
  const inr = buildForecast({ accounts: [{ ...cur, currency: 'INR' }, owing], entries: [], rules: [], rates, currency: 'INR', today: TODAY, days: 30 });
  assert.equal(at(inr, '2027-01-25'), 100000 - 500000);
});

test('forecast: shared spend counts once in the variable-spend average, the split pair once (spend half only)', () => {
  const past = (o) => E({ date: '2027-01-15', ...o });
  const withSpend = fc([cur, flat], [past({ kind: 'spend', accountId: 'flat', amount: 9000, categoryId: 'groceries' })], 90);
  const pair = fc([cur, flat], [
    past({ kind: 'spend', accountId: 'cur', amount: 3000, categoryId: 'groceries', splitGroup: 'g' }),
    past({ kind: 'transfer', accountId: 'cur', toAccountId: 'flat', amount: 6000, splitGroup: 'g' }),
  ], 90);
  // 9000 over 90 days = 100/day; pair: cash already moved (start 91000), 3000/90 per day
  assert.equal(at(withSpend, '2027-01-30'), 100000 - 1000);
  assert.equal(at(pair, '2027-01-30'), 91000 - Math.round(3000 * 10 / 90));
});

test('forecast: future transfers between cash and shared move cash; spend from shared does not', () => {
  const entries = [
    E({ kind: 'transfer', date: '2027-01-22', accountId: 'flat', toAccountId: 'cur', amount: 2000 }), // flatmate paid me
    E({ kind: 'transfer', date: '2027-01-23', accountId: 'cur', toAccountId: 'flat', amount: 500 }), // I settled up
    E({ kind: 'spend', date: '2027-01-24', accountId: 'flat', amount: 9999, categoryId: 'groceries' }),
  ];
  const f = buildForecast({ accounts: [cur, flat], entries, rules: [], rates, currency: 'GBP', today: TODAY, days: 10 });
  const at = (d) => f.points.find((p) => p.date === d).balance;
  assert.equal(at('2027-01-22'), 102000);
  assert.equal(at('2027-01-23'), 101500);
  assert.equal(at('2027-01-24'), 101500);
});

// ---------------------------------------------------------------- entry form
test('entryFromForm: spend from shared allowed, income into shared refused, transfers both ways allowed', () => {
  const accs = [cur, flat];
  const s = entryFromForm({ kind: 'spend', amountText: '12.00', accountId: 'flat', categoryId: 'groceries', date: TODAY }, accs);
  assert.equal(s.accountId, 'flat');
  throwsField(() => entryFromForm({ kind: 'income', amountText: '12.00', accountId: 'flat', date: TODAY }, accs), 'account', /transfer/);
  assert.equal(entryFromForm({ kind: 'transfer', amountText: '5', accountId: 'flat', toAccountId: 'cur', date: TODAY }, accs).toAccountId, 'cur');
  assert.equal(entryFromForm({ kind: 'transfer', amountText: '5', accountId: 'cur', toAccountId: 'flat', date: TODAY }, accs).toAccountId, 'flat');
});

test('defaultAccountId never starts on a shared account when another exists', () => {
  const a = { ...flat, name: 'Aaa share' };
  assert.equal(defaultAccountId([a, cur], null), 'cur');
  assert.equal(defaultAccountId([a, { id: 'card', type: 'credit_card', name: 'Card' }], null), 'card');
  assert.equal(defaultAccountId([a], null), 'flat');
  // After a settle-up or share paid from the shared account, the next Add still starts on real money.
  assert.equal(defaultAccountId([a, cur], 'flat'), 'cur');
  assert.equal(defaultAccountId([a], 'flat'), 'flat');
});

// ---------------------------------------------------------------- split helper
test('equalShare: remainder pence go to me (the payer); others owe whole equal shares; 2-20 people', () => {
  assert.equal(equalShare(1000, 3), 334); // others: 2 x 333 = 666
  assert.equal(equalShare(1001, 3), 335); // others: 2 x 333 = 666
  assert.equal(equalShare(1002, 3), 334);
  assert.equal(equalShare(999, 2), 500);
  assert.equal(equalShare(7, 4), 4);
  assert.equal(equalShare(2000, 20), 100);
  for (const bad of [0, 1, 1.5, 21, NaN]) {
    assert.throws(() => equalShare(1000, bad), (e) => e.field === 'people' && /2 to 20/.test(e.message), String(bad));
  }
  // too small to split: a clear message, never a dead end
  assert.throws(() => equalShare(1, 2), (e) => e.field === 'people' && /too small/i.test(e.message) && /your share/i.test(e.message));
  assert.throws(() => equalShare(19, 20), (e) => e.field === 'people' && /too small/i.test(e.message));
});

const splitArgs = (o = {}) => ({ total: 1000, myShare: 334, accountId: 'cur', sharedId: 'flat', currency: 'GBP', date: TODAY,
  categoryId: 'groceries', note: 'Demo shop', splitGroup: 'g1', ...o });

test('splitEntries: spend of my share + transfer of the rest, linked by splitGroup, exact minor units', () => {
  const [spend, transfer] = splitEntries(splitArgs());
  assert.deepEqual(spend, { kind: 'spend', accountId: 'cur', amount: 334, currency: 'GBP', categoryId: 'groceries', date: TODAY, note: 'Demo shop', splitGroup: 'g1' });
  assert.deepEqual(transfer, { kind: 'transfer', accountId: 'cur', toAccountId: 'flat', amount: 666, currency: 'GBP', date: TODAY, note: 'Demo shop', splitGroup: 'g1' });
  assert.equal(spend.amount + transfer.amount, 1000);
  const noNote = splitEntries(splitArgs({ note: '' }));
  assert.equal('note' in noNote[0], false);
});

test('splitEntries: my share 0 (I paid for others entirely) gives a single transfer; validation', () => {
  const only = splitEntries(splitArgs({ myShare: 0 }));
  assert.equal(only.length, 1);
  assert.equal(only[0].kind, 'transfer');
  assert.equal(only[0].amount, 1000);
  assert.throws(() => splitEntries(splitArgs({ myShare: 1000 })), (e) => e.field === 'myShare' && /whole bill/.test(e.message));
  assert.throws(() => splitEntries(splitArgs({ myShare: 1200 })), (e) => e.field === 'myShare');
  assert.throws(() => splitEntries(splitArgs({ myShare: -1 })), (e) => e.field === 'myShare');
  assert.throws(() => splitEntries(splitArgs({ myShare: 3.5 })), (e) => e.field === 'myShare');
  assert.throws(() => splitEntries(splitArgs({ total: 0 })), (e) => e.field === 'amount');
  assert.throws(() => splitEntries(splitArgs({ splitGroup: '' })), /splitGroup/);
  assert.throws(() => splitEntries(splitArgs({ splitGroup: 'x'.repeat(SPLIT_GROUP_MAX + 1) })), /splitGroup/);
});

test('splitFromForm: validates via entryFromForm, strict my-share parsing, shared account checks', () => {
  const accs = [cur, flat, { id: 'flatInr', name: 'Demo INR Share', type: 'shared', currency: 'INR', openingBalance: 0 }];
  const f = (o = {}) => ({ kind: 'spend', amountText: '10.00', accountId: 'cur', categoryId: 'groceries', date: TODAY,
    sharedId: 'flat', myShareText: '3.34', ...o });
  const [spend, transfer] = splitFromForm(f(), accs, {}, 'g9');
  assert.equal(spend.amount, 334); assert.equal(transfer.amount, 666); assert.equal(transfer.splitGroup, 'g9');
  assert.equal(splitFromForm(f({ myShareText: '0' }), accs, {}, 'g9').length, 1);
  assert.throws(() => splitFromForm(f({ myShareText: '3,34' }), accs, {}, 'g'), (e) => e.field === 'myShare' && /point/.test(e.message));
  assert.throws(() => splitFromForm(f({ myShareText: '' }), accs, {}, 'g'), (e) => e.field === 'myShare');
  assert.throws(() => splitFromForm(f({ myShareText: 'abc' }), accs, {}, 'g'), (e) => e.field === 'myShare');
  assert.throws(() => splitFromForm(f({ myShareText: '10.00' }), accs, {}, 'g'), (e) => e.field === 'myShare');
  assert.throws(() => splitFromForm(f({ sharedId: 'cur' }), accs, {}, 'g'), (e) => e.field === 'shared');
  assert.throws(() => splitFromForm(f({ sharedId: 'flatInr' }), accs, {}, 'g'), (e) => e.field === 'shared' && /currency/.test(e.message));
  assert.throws(() => splitFromForm(f({ accountId: 'flat' }), accs, {}, 'g'), (e) => e.field === 'account');
  assert.throws(() => splitFromForm(f({ kind: 'income' }), accs, {}, 'g'), (e) => e.field === 'kind');
  assert.throws(() => splitFromForm(f({ amountText: '' }), accs, {}, 'g'), (e) => e.field === 'amount');
});

test('splitPartner finds the live other half only', () => {
  const a = { id: 'a', splitGroup: 'g' }; const b = { id: 'b', splitGroup: 'g' };
  assert.equal(splitPartner([a, b], a), b);
  assert.equal(splitPartner([a, { ...b, deletedAt: 'x' }], a), null);
  assert.equal(splitPartner([{ id: 'c' }, b], { id: 'c' }), null);
});

test('sharedStatus: direction in words, never colour alone', () => {
  assert.deepEqual(sharedStatus(4200, 'GBP'), { direction: 'owed', text: 'They owe you £42.00' });
  assert.deepEqual(sharedStatus(-1850, 'GBP'), { direction: 'owe', text: 'You owe £18.50' });
  assert.deepEqual(sharedStatus(0, 'GBP'), { direction: 'settled', text: 'All settled' });
});

test('settleUpPlan: direction, same-currency spendable account, blocked when none exists', () => {
  const inrCur = { id: 'inr', name: 'Demo INR', type: 'savings', currency: 'INR', openingBalance: 0 };
  const card = { id: 'card', name: 'Demo Card', type: 'credit_card', currency: 'GBP', openingBalance: 0 };
  const accs = [cur, flat, inrCur, card];
  assert.deepEqual(settleUpPlan(flat, -1850, accs, null), { kind: 'transfer', accountId: 'cur', toAccountId: 'flat', amount: 1850, note: 'Settle up' });
  assert.deepEqual(settleUpPlan(flat, 4200, accs, null), { kind: 'transfer', accountId: 'flat', toAccountId: 'cur', amount: 4200, note: 'Settle up' });
  assert.equal(settleUpPlan(flat, 0, accs, null), null);
  // last-used account wins when it qualifies; a card never does
  const cash = { id: 'cash', name: 'Demo Cash', type: 'cash', currency: 'GBP', openingBalance: 0 };
  assert.equal(settleUpPlan(flat, -100, [...accs, cash], 'cash').accountId, 'cash');
  assert.equal(settleUpPlan(flat, -100, [...accs, cash], 'card').accountId, 'cash'); // first by name, never the card
  // no spendable account in the shared account's currency: no amount in the wrong currency, a clear reason
  const blocked = settleUpPlan({ ...flat, currency: 'INR' }, -1850, accs.filter((a) => a.id !== 'inr'), null);
  assert.deepEqual(Object.keys(blocked), ['blocked']);
  assert.match(blocked.blocked, /rupees/);
  const hiddenOnly = settleUpPlan(flat, -1850, [flat, { ...cur, hidden: true }], null);
  assert.match(hiddenOnly.blocked, /pounds/);
});

test('splitUndoIds: undo of a split add removes whichever halves are still live', () => {
  const saved = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(splitUndoIds([{ id: 'a' }, { id: 'b' }], saved), ['a', 'b']);
  assert.deepEqual(splitUndoIds([{ id: 'a', deletedAt: 'x' }, { id: 'b', amount: 9 }], saved), ['b']);
  assert.deepEqual(splitUndoIds([{ id: 'b', deletedAt: 'x' }], saved), []);
});

test('settleByToClear: a settle-up that brings a shared balance to exactly 0 clears a past settle-by', () => {
  const acc = { ...flat, openingBalance: -1850, settleBy: '2027-01-10' };
  const settle = { id: 's', kind: 'transfer', date: TODAY, accountId: 'cur', toAccountId: 'flat', amount: 1850, currency: 'GBP' };
  assert.deepEqual(settleByToClear([cur, acc], [settle], settle, TODAY), ['flat']);
  // not settled exactly, future settle-by, or no settle-by: nothing to clear
  assert.deepEqual(settleByToClear([cur, acc], [{ ...settle, amount: 1000 }], { ...settle, amount: 1000 }, TODAY), []);
  assert.deepEqual(settleByToClear([cur, { ...acc, settleBy: '2027-02-01' }], [settle], settle, TODAY), []);
  assert.deepEqual(settleByToClear([cur, { ...acc, settleBy: undefined }], [settle], settle, TODAY), []);
  // a future-dated settle-up doesn't settle anything today
  const later = { ...settle, date: '2027-01-30' };
  assert.deepEqual(settleByToClear([cur, acc], [later], later, TODAY), []);
});

// ---------------------------------------------------------------- accounts view-model
const st = (accounts, entries = []) => ({ accounts, entries, rules: [], goals: [], settings: { displayCurrency: 'GBP', rates } });

test('accountsViewModel: "Shared & owed" group after Cards & Pay-later, signed totals, direction text', () => {
  const ids = GROUPS.map((g) => g.id);
  assert.equal(ids.indexOf('shared'), ids.indexOf('cards') + 1);
  const card = { id: 'card', name: 'Demo Card', type: 'credit_card', currency: 'GBP', openingBalance: -1000 };
  const a = { ...flat, id: 'a', name: 'B share', openingBalance: 4200 };
  const b = { ...flat, id: 'b', name: 'A share', openingBalance: -1850, settleBy: '2027-01-25' };
  const c = { ...flat, id: 'c', name: 'C share', openingBalance: 0 };
  const vm = accountsViewModel(st([cur, card, a, b, c]), TODAY);
  assert.deepEqual(vm.groups.map((g) => g.id), ['cash', 'cards', 'shared']);
  const g = vm.groups.find((x) => x.id === 'shared');
  assert.equal(g.title, 'Shared & owed');
  assert.match(g.note, /net worth/);
  assert.deepEqual(g.rows.map((r) => r.name), ['A share', 'B share', 'C share']);
  assert.equal(g.total, 2350);
  assert.equal(g.totalText, 'Net: they owe you £23.50');
  const owe = accountsViewModel(st([cur, b]), TODAY).groups.find((x) => x.id === 'shared');
  assert.equal(owe.totalText, 'Net: you owe £18.50');
  assert.equal(accountsViewModel(st([cur, c]), TODAY).groups.find((x) => x.id === 'shared').totalText, 'All settled');
  assert.equal(vm.groups.find((x) => x.id === 'cash').totalText, undefined);
  assert.deepEqual(g.rows.map((r) => r.statusText), ['You owe £18.50', 'They owe you £42.00', 'All settled']);
  assert.deepEqual(g.rows.map((r) => r.direction), ['owe', 'owed', 'settled']);
  assert.equal(g.rows[0].dueDate, '2027-01-25');
  assert.equal(g.rows[0].settleBy, '2027-01-25');
  assert.equal(vm.total, 100000 - 1000 + 2350);
});

test('balanceLabel for shared reads the direction', () => {
  assert.equal(balanceLabel(flat, 10), 'They owe you');
  assert.equal(balanceLabel(flat, -10), 'You owe');
  assert.equal(balanceLabel(flat, 0), 'All settled');
});

test('Home net worth matches Accounts with shared balances; owe list only with settle-by', () => {
  const a = { ...flat, openingBalance: -1850 };
  const s1 = st([cur, a]);
  assert.equal(homeViewModel(s1, TODAY).netWorth, accountsViewModel(s1, TODAY).total);
  assert.deepEqual(homeViewModel(s1, TODAY).owed, []);
  const s2 = st([cur, { ...a, settleBy: '2027-01-25' }]);
  const owed = homeViewModel(s2, TODAY).owed;
  assert.equal(owed.length, 1);
  assert.equal(owed[0].amount, 1850);
  // a real due: it comes off safe to spend (fix round 1)
  assert.equal(homeViewModel(s2, TODAY).safeToSpend, homeViewModel(st([cur]), TODAY).safeToSpend - 1850);
  assert.equal(homeViewModel(s1, TODAY).safeToSpend, homeViewModel(st([cur]), TODAY).safeToSpend);
});

// ---------------------------------------------------------------- insights
test('insights: my share counts once as spend; transfers into/out of shared never count', () => {
  const entries = [
    // I paid a £30 bill, my share £10
    E({ kind: 'spend', accountId: 'cur', amount: 1000, categoryId: 'groceries', splitGroup: 'g' }),
    E({ kind: 'transfer', accountId: 'cur', toAccountId: 'flat', amount: 2000, splitGroup: 'g' }),
    // a flatmate paid utilities, my share £7 from the shared account
    E({ kind: 'spend', accountId: 'flat', amount: 700, categoryId: 'bills-utilities' }),
    // settle-ups both ways
    E({ kind: 'transfer', accountId: 'flat', toAccountId: 'cur', amount: 1300 }),
    E({ kind: 'transfer', accountId: 'cur', toAccountId: 'flat', amount: 100 }),
  ];
  const vm = insightsViewModel(st([cur, flat], entries), { period: 'this-month' }, TODAY);
  assert.equal(vm.total, 1700);
  const by = Object.fromEntries(vm.byCategory.map((c) => [c.categoryId, c.amount]));
  assert.deepEqual(by, { groceries: 1000, 'bills-utilities': 700 });
});

// ---------------------------------------------------------------- backup + sync validators
const backup = (accounts, entries = []) => ({ version: 1, accounts, entries, rules: [], goals: [], settings: [] });
const U = '2027-01-01T00:00:00.000Z';

test('backup + sync accept shared type with negative opening and settleBy, and splitGroup on entries', () => {
  const acc = { ...flat, openingBalance: -1850, settleBy: '2027-02-01', updatedAt: U };
  const e1 = { id: 'x1', kind: 'spend', accountId: 'cur', amount: 334, currency: 'GBP', date: TODAY, categoryId: 'groceries', splitGroup: 'g1', updatedAt: U };
  const e2 = { id: 'x2', kind: 'transfer', accountId: 'cur', toAccountId: 'flat', amount: 666, currency: 'GBP', date: TODAY, splitGroup: 'g1', updatedAt: U };
  const v = validateBackup(backup([{ ...cur, updatedAt: U }, acc], [e1, e2]));
  assert.equal(v.ok, true, v.errors.join('; '));
  assert.deepEqual(syncRecordProblems('accounts', acc), []);
  assert.deepEqual(syncRecordProblems('entries', e1), []);
  assert.deepEqual(syncRecordProblems('entries', e2), []);
});

test('backup + sync reject bad splitGroup, bad settleBy (wrong type or date), unknown type', () => {
  const e = { id: 'x1', kind: 'spend', accountId: 'cur', amount: 334, currency: 'GBP', date: TODAY, updatedAt: U };
  for (const splitGroup of ['', 7, 'x'.repeat(41), { a: 1 }]) {
    assert.notDeepEqual(syncRecordProblems('entries', { ...e, splitGroup }), [], String(splitGroup));
    assert.equal(validateBackup(backup([{ ...cur, updatedAt: U }], [{ ...e, splitGroup }])).ok, false);
  }
  assert.notDeepEqual(syncRecordProblems('accounts', { ...flat, settleBy: '2027-13-01', updatedAt: U }), []);
  assert.notDeepEqual(syncRecordProblems('accounts', { ...cur, settleBy: '2027-02-01', updatedAt: U }), []);
  // The validators never had a sign rule for opening balances (only the form does), so none is added:
  // tightening it would make sync silently skip rows that older builds accepted.
  for (const type of ['credit_card', 'pay_later', 'shared']) {
    assert.deepEqual(syncRecordProblems('accounts', { ...cur, type, openingBalance: -1, updatedAt: U }), [], type);
  }
  assert.notDeepEqual(syncRecordProblems('accounts', { ...cur, type: 'splitwise', updatedAt: U }), []);
});

// ---------------------------------------------------------------- demo data
test('demo data has a shared account with a linked split pair and a positive balance', () => {
  const d = demoData(TODAY);
  const share = d.accounts.find((a) => a.type === 'shared');
  assert.equal(share.name, 'Demo Flat Share');
  const pair = d.entries.filter((e) => e.splitGroup);
  assert.equal(pair.length, 2);
  assert.deepEqual(pair.map((e) => e.kind).sort(), ['spend', 'transfer']);
  assert.ok(accountBalance(share, d.entries.filter((e) => e.date <= TODAY)) > 0);
  assert.equal(validateBackup(backup(d.accounts, d.entries)).ok, true);
});

// ---------------------------------------------------------------- store: atomic pairs
test('store.addEntries / deleteEntries / restoreEntries are atomic over a split pair', async () => {
  const s = await createStore(await openDb(`shared-${Math.random()}`));
  const c = await s.addAccount({ ...cur, id: undefined });
  const f = await s.addAccount({ ...flat, id: undefined });
  const pair = splitEntries(splitArgs({ accountId: c.id, sharedId: f.id }));
  const saved = await s.addEntries(pair);
  assert.equal(saved.length, 2);
  assert.equal(s.state.entries.length, 2);
  assert.ok(saved.every((e) => e.id && e.splitGroup === 'g1'));
  // all-or-nothing: an unknown account in the batch writes nothing
  await assert.rejects(s.addEntries([pair[0], { ...pair[1], toAccountId: 'nope' }]), /UnknownAccount/);
  assert.equal(s.state.entries.length, 2);
  await s.deleteEntries(saved.map((e) => e.id));
  assert.equal(s.state.entries.length, 0);
  await s.restoreEntries(saved.map((e) => e.id));
  assert.equal(s.state.entries.length, 2);
  const out = await s.outbox();
  assert.equal(out.filter((o) => o.store === 'entries').length, 2);
});

// ---------------------------------------------------------------- activity titles
import { transactionsViewModel } from '../js/ui/txn-vm.js';

test('Activity titles name split and settle-up transfers; split rows are flagged', () => {
  const entries = [
    { id: 't1', kind: 'transfer', date: '2027-01-10', accountId: 'cur', toAccountId: 'flat', amount: 666, currency: 'GBP', splitGroup: 'g' },
    { id: 's1', kind: 'spend', date: '2027-01-10', accountId: 'cur', amount: 334, currency: 'GBP', categoryId: 'groceries', splitGroup: 'g' },
    { id: 't2', kind: 'transfer', date: '2027-01-11', accountId: 'flat', toAccountId: 'cur', amount: 100, currency: 'GBP' },
    { id: 't3', kind: 'transfer', date: '2027-01-12', accountId: 'cur', toAccountId: 'flat', amount: 100, currency: 'GBP' },
  ];
  const vm = transactionsViewModel({ accounts: [cur, flat], entries, settings: { displayCurrency: 'GBP', rates } }, {}, TODAY);
  const by = Object.fromEntries(vm.groups.flatMap((g) => g.rows).map((r) => [r.id, r]));
  assert.equal(by.t1.title, 'Split · Demo Flat Share');
  assert.equal(by.t2.title, 'Settle up · Demo Flat Share');
  assert.equal(by.t3.title, 'Settle up · Demo Flat Share');
  assert.equal(by.s1.title, 'Groceries');
  assert.equal(by.s1.split, true);
  assert.equal(by.t2.split, false);
});

// ---------------------------------------------------------------- goals
test('goals: shared accounts are never offered (receivables are not savings)', () => {
  assert.deepEqual(eligibleAccounts([cur, flat]).map((a) => a.id), ['cur']);
});

// ---------------------------------------------------------------- split panel (pure parts)
test('splitHelp: equal split text, odd pence, bad head count, comma, too small, whole bill', () => {
  const h = (o) => splitHelp({ total: 1000, peopleText: '3', myShareText: '', touched: false, currency: 'GBP', sharedName: 'Demo Flat Share', ...o });
  assert.deepEqual(h({}), { equal: 334, text: 'Equal split between 3, you cover the odd pence. Others owe you £6.66, added to Demo Flat Share.' });
  assert.equal(h({ total: 900 }).text, 'Equal split between 3. Others owe you £6.00, added to Demo Flat Share.');
  assert.equal(h({ total: null }).text, 'Enter the whole bill above; your share fills in as an equal split.');
  assert.equal(h({ peopleText: '1' }).text, PEOPLE_HELP);
  assert.equal(h({ peopleText: '1' }).equal, null);
  assert.match(h({ total: 1, peopleText: '2' }).text, /too small/i);
  assert.equal(h({ touched: true, myShareText: '4,00' }).text, 'Use a point for pence, e.g. 12.50');
  assert.match(h({ touched: true, myShareText: '10.00' }).text, /less than the bill \(£10\.00\)/);
  assert.equal(h({ touched: true, myShareText: '0', peopleText: '' }).text, 'Others owe you £10.00, added to Demo Flat Share.');
  assert.equal(PEOPLE_HELP, 'Enter how many people share the bill, 2 to 20, or type your share.');
});

test('sharedFlowHelp: what a shared account does in spend / transfer', () => {
  assert.match(sharedFlowHelp('spend', flat, null), /you owe them more/);
  assert.match(sharedFlowHelp('transfer', cur, flat), /goes up/);
  assert.match(sharedFlowHelp('transfer', flat, cur), /goes down/);
  assert.equal(sharedFlowHelp('spend', cur, null), '');
  assert.equal(sharedFlowHelp('income', cur, null), '');
});
