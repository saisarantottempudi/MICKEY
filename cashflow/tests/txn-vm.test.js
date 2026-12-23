import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transactionsViewModel, dayLabel } from '../js/ui/txn-vm.js';

const TODAY = '2027-01-10';
const rates = { GBP_INR: 100, asOf: TODAY, source: 'api', stale: false };
const accounts = [
  { id: 'cur', name: 'UK Current', type: 'current', currency: 'GBP' },
  { id: 'sb', name: 'India SB', type: 'savings', currency: 'INR' },
  { id: 'card', name: 'Visa', type: 'credit_card', currency: 'GBP' },
];
const E = (id, o) => ({ id, updatedAt: `2027-01-01T00:00:0${id.slice(-1)}Z`, currency: 'GBP', ...o });
const entries = [
  E('e1', { kind: 'spend', date: '2027-01-10', accountId: 'cur', amount: 1250, categoryId: 'groceries', note: 'Weekly shop' }),
  E('e2', { kind: 'income', date: '2027-01-10', accountId: 'cur', amount: 300000, categoryId: 'salary' }),
  E('e3', { kind: 'transfer', date: '2027-01-09', accountId: 'cur', toAccountId: 'sb', amount: 10000, toAmount: 1100000, rate: 110 }),
  E('e4', { kind: 'transfer', date: '2027-01-03', accountId: 'cur', toAccountId: 'card', amount: 20000 }),
  E('e5', { kind: 'spend', date: '2027-01-03', accountId: 'sb', amount: 50000, currency: 'INR', categoryId: 'family-support' }),
  E('e6', { kind: 'spend', date: '2026-12-01', accountId: 'ghost', amount: 700, categoryId: 'takeout' }),
  E('e7', { kind: 'spend', date: '2027-01-08', accountId: 'cur', amount: 999, deletedAt: 'x' }),
  E('e8', { kind: 'income', date: '2027-01-02', accountId: 'cur', amount: 500, categoryId: 'other' }),
];
const state = (o = {}) => ({ accounts, entries, settings: { displayCurrency: 'GBP', rates }, ...o });
const rows = (vm) => vm.groups.flatMap((g) => g.rows);
const isFiniteDeep = (v) => (typeof v === 'number' ? Number.isFinite(v)
  : v && typeof v === 'object' ? Object.values(v).every(isFiniteDeep) : true);

test('dayLabel: Today, Yesterday, Tomorrow, weekday date, year when different', () => {
  assert.equal(dayLabel('2027-01-10', TODAY), 'Today');
  assert.equal(dayLabel('2027-01-09', TODAY), 'Yesterday');
  assert.equal(dayLabel('2027-01-11', TODAY), 'Tomorrow');
  assert.equal(dayLabel('2027-01-03', TODAY), 'Sun 3 Jan');
  assert.equal(dayLabel('2026-12-01', TODAY), 'Tue 1 Dec 2026');
});

test('live entries grouped by day desc; within a day by updatedAt desc', () => {
  const vm = transactionsViewModel(state(), {}, TODAY);
  assert.deepEqual(vm.groups.map((g) => [g.date, g.label]), [
    ['2027-01-10', 'Today'], ['2027-01-09', 'Yesterday'], ['2027-01-03', 'Sun 3 Jan'], ['2027-01-02', 'Sat 2 Jan'], ['2026-12-01', 'Tue 1 Dec 2026'],
  ]);
  assert.deepEqual(vm.groups[0].rows.map((r) => r.id), ['e2', 'e1']);
  assert.deepEqual(vm.groups[2].rows.map((r) => r.id), ['e5', 'e4']);
  assert.equal(rows(vm).some((r) => r.id === 'e7'), false);
  assert.equal(vm.total, 7);
});

test('row titles, subtitles, signed native amounts, converted, tone', () => {
  const vm = transactionsViewModel(state(), {}, TODAY);
  const r = (id) => rows(vm).find((x) => x.id === id);
  assert.deepEqual(
    { title: r('e1').title, subtitle: r('e1').subtitle, note: r('e1').note, amountDisplay: r('e1').amountDisplay, converted: r('e1').converted, tone: r('e1').tone },
    { title: 'Groceries', subtitle: 'UK Current', note: 'Weekly shop', amountDisplay: '−£12.50', converted: -1250, tone: 'spend' },
  );
  assert.equal(r('e1').icon, '🛒');
  assert.equal(r('e2').title, 'Salary');
  assert.equal(r('e2').amountDisplay, '+£3,000.00');
  assert.equal(r('e2').tone, 'income');
  assert.equal(r('e8').title, 'Income');
  assert.equal(r('e3').title, 'Transfer');
  assert.equal(r('e3').subtitle, 'UK Current → India SB');
  assert.equal(r('e3').amountDisplay, '£100.00');
  assert.equal(r('e3').toAmountDisplay, '₹11,000.00');
  assert.equal(r('e3').tone, 'transfer');
  assert.equal(r('e3').converted, 10000);
  assert.equal(r('e4').title, 'Pay bill · Visa');
  assert.equal(r('e4').subtitle, 'UK Current → Visa');
  assert.equal(r('e4').toAmountDisplay, null);
  assert.equal(r('e5').amountDisplay, '−₹500.00');
  assert.equal(r('e5').converted, -500);
  assert.equal(r('e6').subtitle, 'Deleted account');
});

test('filters: kind, category, account (either side of a transfer)', () => {
  const ids = (f) => rows(transactionsViewModel(state(), f, TODAY)).map((r) => r.id).sort();
  assert.deepEqual(ids({ kind: 'spend' }), ['e1', 'e5', 'e6']);
  assert.deepEqual(ids({ kind: 'income' }), ['e2', 'e8']);
  assert.deepEqual(ids({ kind: 'transfer' }), ['e3', 'e4']);
  assert.deepEqual(ids({ categoryId: 'groceries' }), ['e1']);
  assert.deepEqual(ids({ accountId: 'sb' }), ['e3', 'e5']);
  assert.deepEqual(ids({ accountId: 'card', kind: 'transfer' }), ['e4']);
  assert.deepEqual(ids({ kind: 'all', categoryId: '', accountId: null }), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e8']);
});

test('search: note, category label, account names; case-insensitive and trimmed', () => {
  const ids = (q) => rows(transactionsViewModel(state(), { q }, TODAY)).map((r) => r.id).sort();
  assert.deepEqual(ids('  WEEKLY '), ['e1']);
  assert.deepEqual(ids('family'), ['e5']);
  assert.deepEqual(ids('india'), ['e3', 'e5']);
  assert.deepEqual(ids('visa'), ['e4']);
  assert.deepEqual(ids('deleted'), ['e6']);
  assert.deepEqual(ids('zzz'), []);
});

test('summary: count and net in display currency; transfers count only with an account filter', () => {
  const all = transactionsViewModel(state(), {}, TODAY);
  assert.deepEqual(all.summary, { count: 7, net: 300000 + 500 - 1250 - 500 - 700, currency: 'GBP' });
  const sb = transactionsViewModel(state(), { accountId: 'sb' }, TODAY);
  assert.equal(sb.summary.net, 11000 - 500); // received ₹11,000 = £110, spent ₹500 = £5
  const card = transactionsViewModel(state(), { accountId: 'cur', kind: 'transfer' }, TODAY);
  assert.equal(card.summary.net, -30000);
  const inr = transactionsViewModel(state({ settings: { displayCurrency: 'INR', rates } }), { kind: 'spend' }, TODAY);
  assert.deepEqual(inr.summary, { count: 3, net: -(125000 + 50000 + 70000), currency: 'INR' });
});

test('limit caps rows with hasMore; default 200', () => {
  const vm = transactionsViewModel(state(), {}, TODAY, 3);
  assert.equal(rows(vm).length, 3);
  assert.equal(vm.shown, 3);
  assert.equal(vm.hasMore, true);
  assert.equal(vm.summary.count, 7); // summary covers the whole filtered set
  assert.deepEqual(rows(vm).map((r) => r.id), ['e2', 'e1', 'e3']);
  const many = Array.from({ length: 250 }, (_, i) => E(`m${i}`, { kind: 'spend', date: '2027-01-01', accountId: 'cur', amount: 100 }));
  const big = transactionsViewModel(state({ entries: many }), {}, TODAY);
  assert.equal(big.shown, 200);
  assert.equal(big.hasMore, true);
  assert.equal(transactionsViewModel(state(), {}, TODAY).hasMore, false);
});

test('empty and no-results states are finite', () => {
  const empty = transactionsViewModel({ accounts: [], entries: [], settings: {} }, {}, TODAY);
  assert.equal(empty.isEmpty, true);
  assert.deepEqual(empty.groups, []);
  assert.ok(isFiniteDeep(empty));
  const none = transactionsViewModel(state(), { q: 'nothing matches' }, TODAY);
  assert.equal(none.isEmpty, false);
  assert.equal(none.total, 0);
  assert.deepEqual(none.summary, { count: 0, net: 0, currency: 'GBP' });
  assert.ok(isFiniteDeep(transactionsViewModel(state({ settings: {} }), {}, TODAY)));
});

test('5,000 entries: only the shown rows are formatted; search does not format', () => {
  const many = Array.from({ length: 5000 }, (_, i) => E(`m${i}`, {
    kind: i % 3 ? 'spend' : 'transfer', date: `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
    accountId: 'cur', toAccountId: i % 3 ? undefined : 'sb', toAmount: i % 3 ? undefined : 11000, amount: 100 + i,
    categoryId: i % 3 ? 'groceries' : undefined, note: `note ${i}`,
  }));
  let calls = 0;
  const format = (m, c) => { calls += 1; return `${c}${m}`; };
  const vm = transactionsViewModel(state({ entries: many }), {}, TODAY, 200, { format });
  assert.equal(vm.total, 5000);
  assert.equal(vm.shown, 200);
  assert.ok(calls >= 200 && calls <= 200 * 2, `formatted ${calls} values for 200 rows`); // amount + received amount at most
  calls = 0;
  const searched = transactionsViewModel(state({ entries: many }), { q: 'note 49' }, TODAY, 200, { format });
  assert.equal(searched.total, 111); // "note 49", "note 490".."note 499", "note 4900".."note 4999"
  assert.ok(calls <= searched.shown * 2);
  assert.equal(rows(searched).length, searched.shown);
});

test('from/to date range filter (inclusive) combines with category', () => {
  const vm = transactionsViewModel(state(), { from: '2027-01-03', to: '2027-01-09' }, TODAY);
  assert.deepEqual(rows(vm).map((r) => r.id).sort(), ['e3', 'e4', 'e5']);
  const cat = transactionsViewModel(state(), { from: '2027-01-01', to: '2027-01-31', categoryId: 'groceries', kind: 'spend' }, TODAY);
  assert.deepEqual(rows(cat).map((r) => r.id), ['e1']);
});

test('custom and renamed categories show their live label', () => {
  const settings = { displayCurrency: 'GBP', rates, categories: { custom: [{ id: 'custom-pets', label: 'Pets', icon: '★' }], labels: { 'spend:groceries': 'Food shop' }, hidden: ['spend:groceries'] } };
  const extra = { id: 'p1', updatedAt: 'z', kind: 'spend', date: '2027-01-10', accountId: 'cur', amount: 100, currency: 'GBP', categoryId: 'custom-pets' };
  const vm = transactionsViewModel(state({ settings, entries: [...entries, extra] }), {}, TODAY);
  const byId = Object.fromEntries(rows(vm).map((r) => [r.id, r]));
  assert.equal(byId.p1.title, 'Pets');
  assert.equal(byId.p1.icon, '★');
  assert.equal(byId.e1.title, 'Food shop');
  assert.equal(transactionsViewModel(state({ settings }), { q: 'food shop' }, TODAY).total, 1);
});
