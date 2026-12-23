import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryFromForm, ruleFromForm, rankCategories, amountEcho } from '../js/ui/entry-form.js';
import { nextVisibleIndex, tabbableIndex } from '../js/ui/chip-nav.js';

const accounts = [
  { id: 'cur', name: 'Current', type: 'current', currency: 'GBP', openingBalance: 100000 },
  { id: 'card', name: 'Card', type: 'credit_card', currency: 'GBP', openingBalance: 0, dueDay: 20 },
  { id: 'sb', name: 'India SB', type: 'savings', currency: 'INR', openingBalance: 0 },
  { id: 'gone', name: 'Old', type: 'cash', currency: 'GBP', deletedAt: '2026-01-01T00:00:00Z' },
];
const spend = (o = {}) => ({ kind: 'spend', amountText: '12.50', accountId: 'card', categoryId: 'groceries', date: '2027-01-10', ...o });
const transfer = (o = {}) => ({ kind: 'transfer', amountText: '100', accountId: 'cur', toAccountId: 'sb', toAmountText: '11,000', date: '2027-01-10', ...o });
const throwsMsg = (fn, message, field) => assert.throws(fn, (e) => {
  assert.equal(e.message, message);
  if (field) assert.equal(e.field, field);
  return true;
});

test('valid spend on a card: kind spend, minor units, account currency, no id', () => {
  const e = entryFromForm(spend({ note: '  Weekly shop ' }), accounts);
  assert.deepEqual(e, { kind: 'spend', date: '2027-01-10', accountId: 'card', amount: 1250, currency: 'GBP', categoryId: 'groceries', note: 'Weekly shop' });
  assert.equal('id' in e, false);
  assert.equal('updatedAt' in e, false);
});

test('spend on an INR account takes INR', () => {
  assert.equal(entryFromForm(spend({ accountId: 'sb', amountText: '1,234.5' }), accounts).currency, 'INR');
  assert.equal(entryFromForm(spend({ accountId: 'sb', amountText: '1,234.5' }), accounts).amount, 123450);
});

test('amount 0, empty, negative, garbage and 3 decimals throw', () => {
  for (const amountText of ['0', '0.00', '', '   ', '-5', 'abc', '1.234', 'NaN', undefined]) {
    throwsMsg(() => entryFromForm(spend({ amountText }), accounts), 'Enter an amount above zero', 'amount');
  }
});

test('no account or unknown/deleted account throws', () => {
  for (const accountId of [undefined, '', 'nope', 'gone']) {
    throwsMsg(() => entryFromForm(spend({ accountId }), accounts), 'Choose an account', 'account');
  }
});

test('spend with no category defaults to other; unknown category becomes other', () => {
  assert.equal(entryFromForm(spend({ categoryId: undefined }), accounts).categoryId, 'other');
  assert.equal(entryFromForm(spend({ categoryId: 'salary' }), accounts).categoryId, 'other');
});

test('income uses the income list, default other', () => {
  assert.equal(entryFromForm(spend({ kind: 'income', accountId: 'cur', categoryId: 'salary' }), accounts).categoryId, 'salary');
  assert.equal(entryFromForm(spend({ kind: 'income', accountId: 'cur', categoryId: 'interest' }), accounts).categoryId, 'interest');
  assert.equal(entryFromForm(spend({ kind: 'income', accountId: 'cur', categoryId: undefined }), accounts).categoryId, 'other');
  assert.equal(entryFromForm(spend({ kind: 'income', accountId: 'cur', categoryId: 'groceries' }), accounts).categoryId, 'other');
});

test('empty note is omitted', () => {
  assert.equal('note' in entryFromForm(spend({ note: '   ' }), accounts), false);
});

test('invalid dates throw, including Feb 30 and non-ISO', () => {
  for (const date of ['2027-02-30', '2027-13-01', '2027-00-10', '2026-02-29', '10/01/2027', '2027-1-5', '', undefined, '2027-01-10T00:00']) {
    throwsMsg(() => entryFromForm(spend({ date }), accounts), 'Enter a valid date', 'date');
  }
  assert.equal(entryFromForm(spend({ date: '2028-02-29' }), accounts).date, '2028-02-29');
});

test('cross-currency transfer GBP -> INR stores toAmount and rate (dest minor per source minor)', () => {
  const e = entryFromForm(transfer(), accounts);
  assert.deepEqual(e, { kind: 'transfer', date: '2027-01-10', accountId: 'cur', toAccountId: 'sb', amount: 10000, currency: 'GBP', toAmount: 1100000, rate: 110 });
});

test('cross-currency transfer INR -> GBP rate', () => {
  const e = entryFromForm(transfer({ accountId: 'sb', toAccountId: 'cur', amountText: '22000', toAmountText: '200' }), accounts);
  assert.equal(e.currency, 'INR');
  assert.equal(e.amount, 2200000);
  assert.equal(e.toAmount, 20000);
  assert.equal(e.rate, 20000 / 2200000);
});

test('cross-currency transfer without amount received throws', () => {
  for (const toAmountText of [undefined, '', '0', 'x']) {
    throwsMsg(() => entryFromForm(transfer({ toAmountText }), accounts), 'Enter the amount received', 'toAmount');
  }
});

test('transfer with same from/to throws', () => {
  throwsMsg(() => entryFromForm(transfer({ toAccountId: 'cur' }), accounts), 'Choose two different accounts', 'toAccount');
});

test('transfer with no destination throws', () => {
  for (const toAccountId of [undefined, '', 'nope', 'gone']) {
    throwsMsg(() => entryFromForm(transfer({ toAccountId }), accounts), 'Choose a destination account', 'toAccount');
  }
});

test('same-currency transfer (card bill) stores no rate/toAmount and no category', () => {
  const e = entryFromForm(transfer({ toAccountId: 'card', toAmountText: '999', categoryId: 'groceries' }), accounts);
  assert.deepEqual(e, { kind: 'transfer', date: '2027-01-10', accountId: 'cur', toAccountId: 'card', amount: 10000, currency: 'GBP' });
});

test('inputs are not mutated', () => {
  const form = transfer();
  const snap = JSON.stringify([form, accounts]);
  entryFromForm(form, accounts);
  assert.equal(JSON.stringify([form, accounts]), snap);
});

// ---------------------------------------------------------------- rules
test('monthly rule: fields, dayOfMonth from date, no entry fields', () => {
  const r = ruleFromForm(spend({ accountId: 'cur', categoryId: 'rent-housing', date: '2027-01-25', repeat: 'monthly', note: 'Rent' }), accounts);
  assert.deepEqual(r, { kind: 'spend', accountId: 'cur', amount: 1250, currency: 'GBP', categoryId: 'rent-housing', note: 'Rent', frequency: 'monthly', dayOfMonth: 25, startDate: '2027-01-25' });
});

test('weekly and yearly rules have no dayOfMonth', () => {
  const w = ruleFromForm(spend({ repeat: 'weekly' }), accounts);
  assert.equal(w.frequency, 'weekly');
  assert.equal('dayOfMonth' in w, false);
  assert.equal(w.startDate, '2027-01-10');
  const y = ruleFromForm(spend({ repeat: 'yearly', date: '2027-03-31' }), accounts);
  assert.equal(y.frequency, 'yearly');
  assert.equal('dayOfMonth' in y, false);
  assert.equal(y.startDate, '2027-03-31');
});

test('rule with end date', () => {
  assert.equal(ruleFromForm(spend({ repeat: 'monthly', endDate: '2027-12-31' }), accounts).endDate, '2027-12-31');
  assert.equal('endDate' in ruleFromForm(spend({ repeat: 'monthly', endDate: '' }), accounts), false);
});

test('rule end date before/equal start or invalid throws', () => {
  for (const endDate of ['2027-01-09', '2027-01-10', '2027-02-30', 'soon']) {
    throwsMsg(() => ruleFromForm(spend({ repeat: 'monthly', endDate }), accounts), 'End date must be after the start date', 'endDate');
  }
});

test('rule validation reuses entry messages', () => {
  throwsMsg(() => ruleFromForm(spend({ repeat: 'weekly', amountText: '0' }), accounts), 'Enter an amount above zero', 'amount');
  throwsMsg(() => ruleFromForm(spend({ repeat: 'weekly', date: '2027-02-30' }), accounts), 'Enter a valid date', 'date');
});

test('repeating cross-currency transfer keeps toAccountId, toAmount and rate', () => {
  const r = ruleFromForm(transfer({ repeat: 'monthly' }), accounts);
  assert.equal(r.toAccountId, 'sb');
  assert.equal(r.toAmount, 1100000);
  assert.equal(r.rate, 110);
  assert.equal(r.dayOfMonth, 10);
});

test('repeating transfer into a card is allowed', () => {
  assert.equal(ruleFromForm(transfer({ toAccountId: 'card', repeat: 'monthly' }), accounts).toAccountId, 'card');
});

// ---------------------------------------------------------------- category ranking
test('rankCategories puts most-used spend categories first, stable otherwise', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const entries = [
    { kind: 'spend', categoryId: 'c' }, { kind: 'spend', categoryId: 'c' }, { kind: 'spend', categoryId: 'b' },
    { kind: 'income', categoryId: 'd' }, { kind: 'spend', categoryId: 'd', deletedAt: 'x' }, { kind: 'spend', categoryId: 'zz' },
  ];
  assert.deepEqual(rankCategories(list, entries, 'spend').map((c) => c.id), ['c', 'b', 'a', 'd']);
  assert.deepEqual(rankCategories(list, [], 'spend').map((c) => c.id), ['a', 'b', 'c', 'd']);
});

// ---------------------------------------------------------------- comma / symbol handling
test('comma used as the decimal mark gets a specific hint (amount and received)', () => {
  for (const amountText of ['12,50', '12,5', '£12,50']) {
    throwsMsg(() => entryFromForm(spend({ amountText }), accounts), 'Use a point for pence, e.g. 12.50', 'amount');
  }
  throwsMsg(() => entryFromForm(transfer({ toAmountText: '180,50' }), accounts), 'Use a point for pence, e.g. 12.50', 'toAmount');
});

test('malformed comma groups are rejected with the amount message', () => {
  for (const amountText of ['1,2,3', '12,34,5']) {
    throwsMsg(() => entryFromForm(spend({ amountText }), accounts), 'Enter an amount above zero', 'amount');
  }
});

test('symbols and thousands separators parse', () => {
  assert.equal(entryFromForm(spend({ amountText: '£12.50' }), accounts).amount, 1250);
  assert.equal(entryFromForm(spend({ accountId: 'sb', amountText: '₹1,00,000.00' }), accounts).amount, 10000000);
  assert.equal(entryFromForm(spend({ amountText: '1,234' }), accounts).amount, 123400);
  assert.equal(entryFromForm(spend({ amountText: '1,23,456.78' }), accounts).amount, 12345678);
  assert.equal(entryFromForm(spend({ amountText: '1,234,567.8' }), accounts).amount, 123456780);
  assert.equal(entryFromForm(spend({ amountText: '0.5' }), accounts).amount, 50);
  assert.equal(entryFromForm(transfer({ toAmountText: '₹11,000' }), accounts).toAmount, 1100000);
});

test('amountEcho: formatted value, hint or nothing', () => {
  assert.deepEqual(amountEcho('', 'GBP'), { text: '', ok: false });
  assert.deepEqual(amountEcho('10020000', 'GBP'), { text: '£10,020,000.00', ok: true });
  assert.deepEqual(amountEcho('100000', 'INR'), { text: '₹1,00,000.00', ok: true });
  assert.deepEqual(amountEcho('12,50', 'GBP'), { text: 'Use a point for pence, e.g. 12.50', ok: false });
  assert.deepEqual(amountEcho('abc', 'GBP'), { text: 'Enter an amount above zero', ok: false });
});

// ---------------------------------------------------------------- chip keyboard navigation
test('nextVisibleIndex skips hidden chips and wraps', () => {
  const vis = [true, true, false, false, true];
  assert.equal(nextVisibleIndex(1, 1, vis), 4);
  assert.equal(nextVisibleIndex(4, 1, vis), 0);
  assert.equal(nextVisibleIndex(0, -1, vis), 4);
  assert.equal(nextVisibleIndex(-1, 1, vis), 0);
  assert.equal(nextVisibleIndex(0, 'first', vis), 0);
  assert.equal(nextVisibleIndex(0, 'last', vis), 4);
  assert.equal(nextVisibleIndex(0, 1, [false, false]), -1);
});

test('tabbableIndex sits on the chosen chip only when visible, else the first visible', () => {
  assert.equal(tabbableIndex(1, [true, true, true]), 1);
  assert.equal(tabbableIndex(2, [false, true, false]), 1);
  assert.equal(tabbableIndex(-1, [false, true, true]), 1);
  assert.equal(tabbableIndex(-1, [false, false]), -1);
});

test('custom and hidden categories are kept when settings are passed; unknown ids become other', () => {
  const settings = { categories: { custom: [{ id: 'custom-pets', label: 'Pets', icon: '★' }], labels: {}, hidden: ['spend:gifts'] } };
  const f = (categoryId) => ({ kind: 'spend', amountText: '5', accountId: 'cur', categoryId, date: '2027-01-10' });
  assert.equal(entryFromForm(f('custom-pets'), accounts, settings).categoryId, 'custom-pets');
  assert.equal(entryFromForm(f('gifts'), accounts, settings).categoryId, 'gifts'); // hidden: editing keeps it
  assert.equal(entryFromForm(f('custom-gone'), accounts, settings).categoryId, 'other');
  assert.equal(entryFromForm(f('custom-pets'), accounts).categoryId, 'other'); // no settings: built-ins only
  const rule = ruleFromForm({ ...f('custom-pets'), repeat: 'monthly' }, accounts, settings);
  assert.equal(rule.categoryId, 'custom-pets');
});

test('defaultAccountId: last used if still listed, else first spendable (real before demo), never a card first', async () => {
  const { defaultAccountId } = await import('../js/ui/entry-form.js');
  const accs = [
    { id: 'card', type: 'credit_card', name: 'A card' },
    { id: 'demo', type: 'cash', name: 'Demo Cash', isDemo: true },
    { id: 'dep', type: 'deposit', name: 'B deposit' },
    { id: 'sav', type: 'savings', name: 'C savings' },
    { id: 'cur', type: 'current', name: 'Z current' },
  ];
  assert.equal(defaultAccountId(accs, 'sav'), 'sav');
  assert.equal(defaultAccountId(accs, 'gone'), 'cur');
  assert.equal(defaultAccountId(accs, null), 'cur');
  assert.equal(defaultAccountId(accs.filter((a) => a.id !== 'cur'), null), 'sav');
  assert.equal(defaultAccountId(accs.filter((a) => !['cur', 'sav'].includes(a.id)), null), 'demo');
  assert.equal(defaultAccountId([accs[0]], null), 'card');
  assert.equal(defaultAccountId([], null), null);
});
