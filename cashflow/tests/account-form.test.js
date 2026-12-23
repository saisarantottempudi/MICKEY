import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountFromForm, accountDependents, editPatch, ACCOUNT_TYPE_INFO } from '../js/ui/account-form.js';
import { parseOpening, amountText } from '../js/format.js';
import { ACCOUNT_TYPES } from '../js/models.js';

const accounts = [
  { id: 'cur', name: 'UK Current', type: 'current', currency: 'GBP', openingBalance: 100000 },
  { id: 'sb', name: 'India SB', type: 'savings', currency: 'INR', openingBalance: 0 },
  { id: 'pot1', name: 'Holiday pot', type: 'pot', currency: 'GBP', openingBalance: 0, parentId: 'cur' },
  { id: 'card', name: 'Card', type: 'credit_card', currency: 'GBP', openingBalance: -5000, statementDay: 3, dueDay: 20 },
  { id: 'gone', name: 'Old Wallet', type: 'cash', currency: 'GBP', openingBalance: 0, deletedAt: '2026-01-01T00:00:00Z' },
];
const opts = { accounts };
const base = (o = {}) => ({ type: 'current', name: 'Demo Current', currency: 'GBP', openingText: '1,250.50', ...o });
const throwsMsg = (fn, message, field) => assert.throws(fn, (e) => {
  assert.equal(e.message, message);
  if (field) assert.equal(e.field, field);
  return true;
});

// ---------------------------------------------------------------- format helpers
test('parseOpening: empty is 0, zero allowed, strict commas, symbol, no negatives', () => {
  assert.equal(parseOpening(''), 0);
  assert.equal(parseOpening('   '), 0);
  assert.equal(parseOpening(undefined), 0);
  assert.equal(parseOpening('0'), 0);
  assert.equal(parseOpening('0.00'), 0);
  assert.equal(parseOpening('1,234.5'), 123450);
  assert.equal(parseOpening('£12.50'), 1250);
  assert.equal(parseOpening('₹1,00,000'), 10000000);
  for (const bad of ['-5', '12,50', '1,2,3', 'abc', '1.234', '££5', '- 5']) {
    assert.throws(() => parseOpening(bad), { message: 'invalid amount' }, bad);
  }
});

test('amountText: plain input text from minor units', () => {
  assert.equal(amountText(4000), '40.00');
  assert.equal(amountText(123456), '1234.56');
  assert.equal(amountText(5), '0.05');
  assert.equal(amountText(-1250), '12.50');
  assert.equal(amountText(NaN), '');
});

// ---------------------------------------------------------------- common fields
test('valid current account: fields, minor units, no id/updatedAt/spendable', () => {
  const a = accountFromForm(base({ name: '  Demo Current ' }), undefined, opts);
  assert.deepEqual(a, { name: 'Demo Current', type: 'current', currency: 'GBP', openingBalance: 125050, hidden: false });
  for (const k of ['id', 'updatedAt', 'spendable']) assert.equal(k in a, false);
});

test('blank opening balance is 0; cash with hidden flag', () => {
  assert.deepEqual(accountFromForm(base({ type: 'cash', openingText: '', hidden: true }), undefined, opts),
    { name: 'Demo Current', type: 'cash', currency: 'GBP', openingBalance: 0, hidden: true });
});

test('unknown type and currency are rejected', () => {
  throwsMsg(() => accountFromForm(base({ type: 'crypto' }), undefined, opts), 'Choose an account type', 'type');
  throwsMsg(() => accountFromForm(base({ currency: 'USD' }), undefined, opts), 'Choose pounds or rupees', 'currency');
});

test('name: required, max 40, unique case-insensitively among live accounts', () => {
  throwsMsg(() => accountFromForm(base({ name: '   ' }), undefined, opts), 'Enter a name', 'name');
  throwsMsg(() => accountFromForm(base({ name: 'x'.repeat(41) }), undefined, opts), 'Keep the name to 40 characters or fewer', 'name');
  assert.equal(accountFromForm(base({ name: 'x'.repeat(40) }), undefined, opts).name.length, 40);
  throwsMsg(() => accountFromForm(base({ name: ' uk current ' }), undefined, opts), 'You already have an account with that name', 'name');
  // a deleted account's name is free again
  assert.equal(accountFromForm(base({ name: 'old wallet' }), undefined, opts).name, 'old wallet');
  // editing keeps its own name
  assert.equal(accountFromForm(base({ name: 'UK CURRENT' }), accounts[0], opts).name, 'UK CURRENT');
});

test('negative opening balance rejected for non-liability types; bad text rejected', () => {
  for (const type of ['current', 'savings', 'cash']) {
    throwsMsg(() => accountFromForm(base({ type, openingText: '-50' }), undefined, opts), 'Opening balance can’t be negative', 'opening');
  }
  throwsMsg(() => accountFromForm(base({ openingText: 'abc' }), undefined, opts), 'Enter a balance like 1,250.00, or leave it blank', 'opening');
  throwsMsg(() => accountFromForm(base({ openingText: '12,50' }), undefined, opts), 'Use a point for pence, e.g. 12.50', 'opening');
});

// ---------------------------------------------------------------- savings / deposit
test('savings accepts an optional rateAPR (0-100, up to 2 decimals)', () => {
  assert.equal('rateAPR' in accountFromForm(base({ type: 'savings' }), undefined, opts), false);
  assert.equal('rateAPR' in accountFromForm(base({ type: 'savings', rateText: '  ' }), undefined, opts), false);
  assert.equal(accountFromForm(base({ type: 'savings', rateText: '4.25' }), undefined, opts).rateAPR, 4.25);
  assert.equal(accountFromForm(base({ type: 'savings', rateText: '0' }), undefined, opts).rateAPR, 0);
  assert.equal(accountFromForm(base({ type: 'savings', rateText: '100' }), undefined, opts).rateAPR, 100);
  for (const rateText of ['100.01', '-1', '4.255', 'abc', '4,5']) {
    throwsMsg(() => accountFromForm(base({ type: 'savings', rateText }), undefined, opts), 'Enter a rate from 0 to 100, like 4.25', 'rate');
  }
});

test('deposit requires maturityDate and rateAPR; optional maturesToAccountId must be live and spendable', () => {
  const dep = (o = {}) => base({ type: 'deposit', currency: 'INR', openingText: '5,00,000', rateText: '7', maturityDate: '2027-06-30', ...o });
  assert.deepEqual(accountFromForm(dep(), undefined, opts),
    { name: 'Demo Current', type: 'deposit', currency: 'INR', openingBalance: 50000000, hidden: false, rateAPR: 7, maturityDate: '2027-06-30' });
  throwsMsg(() => accountFromForm(dep({ rateText: '' }), undefined, opts), 'Enter the interest rate', 'rate');
  throwsMsg(() => accountFromForm(dep({ maturityDate: '' }), undefined, opts), 'Enter a valid maturity date', 'maturityDate');
  throwsMsg(() => accountFromForm(dep({ maturityDate: '2027-02-30' }), undefined, opts), 'Enter a valid maturity date', 'maturityDate');
  assert.equal(accountFromForm(dep({ maturesToAccountId: 'sb' }), undefined, opts).maturesToAccountId, 'sb');
  assert.equal(accountFromForm(dep({ maturesToAccountId: 'cur' }), undefined, opts).maturesToAccountId, 'cur');
  assert.equal('maturesToAccountId' in accountFromForm(dep({ maturesToAccountId: '' }), undefined, opts), false);
  for (const id of ['nope', 'gone', 'card', 'pot1']) {
    throwsMsg(() => accountFromForm(dep({ maturesToAccountId: id }), undefined, opts), 'Choose an account that can receive the money', 'maturesTo');
  }
});

// ---------------------------------------------------------------- pot
test('pot requires a parent: live, not a pot, same currency', () => {
  const pot = (o = {}) => base({ type: 'pot', openingText: '200', ...o });
  assert.deepEqual(accountFromForm(pot({ parentId: 'cur' }), undefined, opts),
    { name: 'Demo Current', type: 'pot', currency: 'GBP', openingBalance: 20000, hidden: false, parentId: 'cur' });
  throwsMsg(() => accountFromForm(pot({ parentId: '' }), undefined, opts), 'Choose the account this pot belongs to', 'parent');
  throwsMsg(() => accountFromForm(pot({ parentId: 'gone' }), undefined, opts), 'Choose the account this pot belongs to', 'parent');
  throwsMsg(() => accountFromForm(pot({ parentId: 'pot1' }), undefined, opts), 'A pot can’t sit inside another pot', 'parent');
  throwsMsg(() => accountFromForm(pot({ parentId: 'sb' }), undefined, opts), 'Choose a parent account in the same currency', 'parent');
  throwsMsg(() => accountFromForm(pot({ parentId: 'cur' }), accounts[0], opts), 'Choose the account this pot belongs to', 'parent');
});

// ---------------------------------------------------------------- credit card
test('credit_card requires statementDay and dueDay 1-28; owed is stored negative; optional limit', () => {
  const card = (o = {}) => base({ type: 'credit_card', openingText: '420', statementDay: '5', dueDay: 25, creditLimitText: '2,000', ...o });
  assert.deepEqual(accountFromForm(card(), undefined, opts),
    { name: 'Demo Current', type: 'credit_card', currency: 'GBP', openingBalance: -42000, hidden: false, statementDay: 5, dueDay: 25, creditLimit: 200000 });
  assert.equal(accountFromForm(card({ openingText: '' }), undefined, opts).openingBalance, 0);
  assert.equal('creditLimit' in accountFromForm(card({ creditLimitText: '' }), undefined, opts), false);
  assert.equal(accountFromForm(card({ creditLimitText: '0' }), undefined, opts).creditLimit, 0);
  for (const statementDay of [undefined, '', 0, '0', 29, '31', '5.5', 'x', -1]) {
    throwsMsg(() => accountFromForm(card({ statementDay }), undefined, opts), 'Statement day must be a day from 1 to 28', 'statementDay');
  }
  for (const dueDay of [undefined, '', 0, 29, '1.5']) {
    throwsMsg(() => accountFromForm(card({ dueDay }), undefined, opts), 'Due day must be a day from 1 to 28', 'dueDay');
  }
  assert.equal(accountFromForm(card({ statementDay: 1, dueDay: '28' }), undefined, opts).dueDay, 28);
  throwsMsg(() => accountFromForm(card({ openingText: '-20' }), undefined, opts), 'Enter what you owe without a minus sign', 'opening');
  throwsMsg(() => accountFromForm(card({ creditLimitText: '-5' }), undefined, opts), 'Enter a credit limit like 2,000, or leave it blank', 'creditLimit');
});

// ---------------------------------------------------------------- pay later
test('pay_later: instalments required; opening = -(sum unpaid) on create', () => {
  const later = (o = {}) => base({
    type: 'pay_later', openingText: '999', // ignored: derived from instalments
    instalments: [{ dueDate: '2027-02-01', amountText: '40' }, { dueDate: '2027-01-01', amountText: '£40.50' }], ...o,
  });
  const made = accountFromForm(later(), undefined, opts);
  assert.ok(made.instalments.every((i) => typeof i.id === 'string' && i.id.length >= 4));
  assert.notEqual(made.instalments[0].id, made.instalments[1].id);
  assert.deepEqual({ ...made, instalments: made.instalments.map(({ id, ...rest }) => rest) }, {
    name: 'Demo Current', type: 'pay_later', currency: 'GBP', openingBalance: -8050, hidden: false,
    instalments: [{ dueDate: '2027-01-01', amount: 4050, paid: false }, { dueDate: '2027-02-01', amount: 4000, paid: false }],
  });
  throwsMsg(() => accountFromForm(later({ instalments: [] }), undefined, opts), 'Add at least one instalment', 'instalments');
  throwsMsg(() => accountFromForm(later({ instalments: undefined }), undefined, opts), 'Add at least one instalment', 'instalments');
  throwsMsg(() => accountFromForm(later({ instalments: [{ dueDate: '2027-01-01', amountText: '40' }, { dueDate: '2027-13-01', amountText: '40' }] }), undefined, opts),
    'Enter a valid date for instalment 2', 'instalment-1-date');
  throwsMsg(() => accountFromForm(later({ instalments: [{ dueDate: '2027-01-01', amountText: '0' }] }), undefined, opts),
    'Enter an amount above zero for instalment 1', 'instalment-0-amount');
  throwsMsg(() => accountFromForm(later({ instalments: [{ dueDate: '2027-01-01', amountText: '12,50' }] }), undefined, opts),
    'Use a point for pence, e.g. 12.50', 'instalment-0-amount');
});

test('pay_later edit keeps the balance consistent: paid rows kept, opening moves by the change in unpaid', () => {
  const existing = {
    id: 'pl', name: 'Demo Pay Later', type: 'pay_later', currency: 'GBP', openingBalance: -12000,
    instalments: [{ dueDate: '2027-01-01', amount: 4000, paid: true }, { dueDate: '2027-02-01', amount: 4000, paid: false }, { dueDate: '2027-03-01', amount: 4000, paid: false }],
  };
  const form = {
    type: 'pay_later', name: 'Demo Pay Later', currency: 'GBP',
    instalments: [{ dueDate: '2027-01-01', amountText: '40.00', paid: true }, { dueDate: '2027-02-01', amountText: '40.00' }, { dueDate: '2027-03-01', amountText: '50.00' }],
  };
  const a = accountFromForm(form, existing, { accounts: [...accounts, existing] });
  // unpaid was 8000, now 9000: owe 1000 more, opening -12000 -> -13000
  assert.equal(a.openingBalance, -13000);
  const { id, ...first } = a.instalments[0];
  assert.deepEqual(first, { dueDate: '2027-01-01', amount: 4000, paid: true });
  assert.ok(id, 'legacy rows without ids get one');
});

// ---------------------------------------------------------------- editing
test('editing: currency locked once the account has entries', () => {
  const ex = accounts[0];
  throwsMsg(() => accountFromForm(base({ name: 'UK Current', currency: 'INR' }), ex, { accounts, hasEntries: true }),
    'Currency can\'t change once an account has entries', 'currency');
  assert.equal(accountFromForm(base({ name: 'UK Current', currency: 'INR' }), ex, { accounts, hasEntries: false }).currency, 'INR');
  assert.equal(accountFromForm(base({ name: 'UK Current' }), ex, { accounts, hasEntries: true }).currency, 'GBP');
});

test('editPatch clears optional fields that are no longer set', () => {
  const p = editPatch({ name: 'Card', type: 'credit_card', currency: 'GBP', openingBalance: 0, hidden: false, statementDay: 1, dueDay: 2 });
  assert.equal('creditLimit' in p, true);
  assert.equal(p.creditLimit, undefined);
  assert.equal(p.statementDay, 1);
});

test('does not mutate inputs', () => {
  const form = base({ type: 'pay_later', instalments: [{ dueDate: '2027-01-01', amountText: '40' }] });
  const snap = JSON.stringify({ form, accounts });
  accountFromForm(form, undefined, opts);
  assert.equal(JSON.stringify({ form, accounts }), snap);
});

test('ACCOUNT_TYPE_INFO covers every type with a label and description', () => {
  assert.deepEqual(ACCOUNT_TYPE_INFO.map((t) => t.type).sort(), [...ACCOUNT_TYPES].sort());
  for (const t of ACCOUNT_TYPE_INFO) { assert.ok(t.label); assert.ok(t.description); }
});

// ---------------------------------------------------------------- dependents
test('accountDependents counts live entries, rules, pots, goals, maturesTo', () => {
  const state = {
    accounts: [
      ...accounts,
      { id: 'pot2', name: 'P2', type: 'pot', currency: 'GBP', parentId: 'cur', deletedAt: 'x' },
      { id: 'fd', name: 'FD', type: 'deposit', currency: 'INR', maturesToAccountId: 'cur' },
    ],
    entries: [
      { id: 'e1', kind: 'spend', accountId: 'cur' },
      { id: 'e2', kind: 'transfer', accountId: 'sb', toAccountId: 'cur' },
      { id: 'e3', kind: 'spend', accountId: 'cur', deletedAt: 'x' },
      { id: 'e4', kind: 'spend', accountId: 'sb' },
    ],
    rules: [{ id: 'r1', accountId: 'card', toAccountId: 'cur' }, { id: 'r2', accountId: 'cur', deletedAt: 'x' }],
    goals: [{ id: 'g1', accountIds: ['pot1', 'cur'] }, { id: 'g2', accountIds: ['cur'], deletedAt: 'x' }, { id: 'g3' }],
  };
  assert.deepEqual(accountDependents(state, 'cur'), { entries: 2, rules: 1, pots: ['pot1'], goals: ['g1'], maturesTo: ['fd'] });
  assert.deepEqual(accountDependents(state, 'card'), { entries: 0, rules: 1, pots: [], goals: [], maturesTo: [] });
  assert.deepEqual(accountDependents(state, 'nobody'), { entries: 0, rules: 0, pots: [], goals: [], maturesTo: [] });
  assert.deepEqual(accountDependents({}, 'cur'), { entries: 0, rules: 0, pots: [], goals: [], maturesTo: [] });
});
