// Pure habit logic (js/habits.js): day/week/month states, streaks, completion, auto money templates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { habitStats, weekStart, dayOfWeek, periodUnit, isScheduledDay, todayHabits } from '../js/habits.js';
import { addDays } from '../js/format.js';

const T = '2027-03-10'; // a Wednesday
const MON = '2027-03-08';
const rates = { GBP_INR: 100, asOf: T, source: 'api', stale: false };
const manual = (o = {}) => ({ id: 'h1', name: 'Walk', icon: 'walk', kind: 'manual', startDate: '2027-01-01', schedule: { type: 'daily' }, ...o });
const auto = (template, params = {}, o = {}) => ({ id: 'h2', name: 'Auto', icon: 'coin', kind: 'auto', startDate: '2027-01-01', rule: { template, params }, ...o });
const log = (date, o = {}) => ({ id: `h1:${date}`, habitId: 'h1', date, ...o });
const logs = (...dates) => dates.map((d) => log(d));
const days = (from, n) => Array.from({ length: n }, (_, i) => addDays(from, i));
const ACC = [
  { id: 'cur', name: 'C', type: 'current', currency: 'GBP', openingBalance: 0 },
  { id: 'inr', name: 'I', type: 'current', currency: 'INR', openingBalance: 0 },
  { id: 'sav', name: 'S', type: 'savings', currency: 'GBP', openingBalance: 0 },
  { id: 'pot', name: 'P', type: 'pot', currency: 'GBP', openingBalance: 0, parentId: 'cur' },
  { id: 'hid', name: 'H', type: 'current', currency: 'GBP', openingBalance: 0, hidden: true },
];
let n = 0;
const spend = (date, amount = 1000, o = {}) => ({ id: `e${++n}`, kind: 'spend', date, accountId: 'cur', amount, currency: 'GBP', categoryId: 'groceries', ...o });
const stats = (habit, data = {}, today = T) => habitStats(habit, { logs: [], entries: [], accounts: ACC, rates, settings: {}, ...data }, today);
const cell = (s, date) => s.last84.find((c) => c.date === date)?.state;

test('date helpers: Monday weeks, day of week 0=Mon..6=Sun, leap day', () => {
  assert.equal(dayOfWeek(MON), 0);
  assert.equal(dayOfWeek('2027-03-14'), 6);
  assert.equal(weekStart(T), MON);
  assert.equal(weekStart('2027-03-14'), MON);
  assert.equal(weekStart('2028-03-01'), '2028-02-28');
  assert.equal(weekStart('2027-01-01'), '2026-12-28'); // crosses a year
});

test('periodUnit and schedules', () => {
  assert.equal(periodUnit(manual()), 'day');
  assert.equal(periodUnit(manual({ schedule: { type: 'weekdays', days: [0, 2] } })), 'day');
  assert.equal(periodUnit(manual({ schedule: { type: 'perWeek', times: 3 } })), 'week');
  assert.equal(periodUnit(auto('no_spend_day')), 'day');
  assert.equal(periodUnit(auto('log_daily')), 'day');
  assert.equal(periodUnit(auto('weekly_spend_under', { amount: 100, currency: 'GBP' })), 'week');
  assert.equal(periodUnit(auto('category_limit_per_week', { categoryId: 'takeout', maxCount: 2 })), 'week');
  assert.equal(periodUnit(auto('save_monthly', { amount: 100, currency: 'GBP' })), 'month');
  assert.equal(periodUnit(auto('no_new_paylater_month')), 'month');
  const mwf = manual({ schedule: { type: 'weekdays', days: [0, 2, 4] } });
  assert.equal(isScheduledDay(mwf, MON), true);
  assert.equal(isScheduledDay(mwf, '2027-03-09'), false);
  assert.equal(isScheduledDay(manual(), '2027-03-09'), true);
});

test('empty data: manual daily, nothing ticked yet today -> streak 0, today in progress, never NaN', () => {
  const s = stats(manual({ startDate: T }));
  assert.equal(s.currentStreak, 0);
  assert.equal(s.bestStreak, 0);
  assert.equal(s.completion30, 0);
  assert.equal(s.completion30Days, 0);
  assert.equal(s.doneToday, 'in-progress');
  assert.equal(s.tickedToday, false);
  assert.equal(s.periodUnit, 'day');
  assert.equal(s.last84.length, 84);
  assert.equal(s.last84[0].date, addDays(MON, -77)); // 12 Monday-aligned weeks ending this Sunday
  assert.equal(s.last84[83].date, '2027-03-14');
  assert.equal(cell(s, T), 'in-progress');
  assert.equal(cell(s, '2027-03-11'), 'future');
  assert.equal(cell(s, '2027-03-09'), 'off', 'before the start date');
});

test('manual daily: today not yet done does not break the streak; ticking today extends it', () => {
  const h = manual();
  const before = stats(h, { logs: logs('2027-03-07', '2027-03-08', '2027-03-09') });
  assert.equal(before.currentStreak, 3);
  assert.equal(before.doneToday, 'in-progress');
  const after = stats(h, { logs: logs('2027-03-07', '2027-03-08', '2027-03-09', T) });
  assert.equal(after.currentStreak, 4);
  assert.equal(after.doneToday, true);
  assert.equal(after.tickedToday, true);
});

test('manual daily: a missed day breaks the streak; best streak remembers the longest run', () => {
  const h = manual();
  const ticks = [...days('2027-02-01', 10), ...days('2027-03-05', 5)]; // 1-10 Feb, 5-9 Mar
  const s = stats(h, { logs: logs(...ticks) });
  assert.equal(s.currentStreak, 5);
  assert.equal(s.bestStreak, 10);
  assert.equal(cell(s, '2027-03-04'), 'missed');
  assert.equal(cell(s, '2027-03-05'), 'done');
});

test('manual daily: yesterday missed -> streak 0 even before today is ticked', () => {
  const s = stats(manual(), { logs: logs('2027-03-07', '2027-03-08') });
  assert.equal(s.currentStreak, 0);
  assert.equal(s.bestStreak, 2);
});

test('weekdays schedule: off days are skipped (neither break nor extend)', () => {
  const h = manual({ schedule: { type: 'weekdays', days: [0, 2, 4] } }); // Mon Wed Fri
  // Fri 5 Mar, Mon 8 Mar ticked; Sat/Sun/Tue off; today (Wed) not yet
  const s = stats(h, { logs: logs('2027-03-03', '2027-03-05', '2027-03-08') });
  assert.equal(s.currentStreak, 3);
  assert.equal(cell(s, '2027-03-09'), 'off');
  assert.equal(cell(s, '2027-03-06'), 'off');
  assert.equal(s.doneToday, 'in-progress');
  // On an off day doneToday is 'off'
  assert.equal(stats(h, { logs: logs('2027-03-08') }, '2027-03-09').doneToday, 'off');
  // A tick on an off day is kept as done but does not join a run on its own schedule
  const extra = stats(h, { logs: logs('2027-03-08', '2027-03-09') });
  assert.equal(cell(extra, '2027-03-09'), 'off');
});

test('ticks before the start date and deleted ticks are ignored; other habits’ logs too', () => {
  const h = manual({ startDate: '2027-03-08' });
  const s = stats(h, { logs: [log('2027-03-06'), log('2027-03-07'), log('2027-03-08'), log('2027-03-09', { deletedAt: '2027-03-09T10:00:00.000Z' }), { id: 'x:2027-03-09', habitId: 'x', date: '2027-03-09' }] });
  assert.equal(cell(s, '2027-03-07'), 'off');
  assert.equal(cell(s, '2027-03-09'), 'missed');
  assert.equal(s.currentStreak, 0);
  assert.equal(s.bestStreak, 1);
});

test('completion30: done / scheduled days in the last 30 (today counts only once done)', () => {
  const h = manual();
  const ticks = days(addDays(T, -29), 29).filter((_, i) => i % 2 === 0); // 15 of the 29 past days
  const s = stats(h, { logs: logs(...ticks) });
  assert.equal(s.completion30Days, 29);
  assert.ok(Math.abs(s.completion30 - 15 / 29) < 1e-9);
  const withToday = stats(h, { logs: logs(...ticks, T) });
  assert.equal(withToday.completion30Days, 30);
  assert.ok(Math.abs(withToday.completion30 - 16 / 30) < 1e-9);
});

test('perWeek: the unit is the week; current week in progress until it ends or becomes impossible', () => {
  const h = manual({ schedule: { type: 'perWeek', times: 3 } });
  // weeks of 22 Feb and 1 Mar: 3 ticks each; this week (8 Mar) 1 tick so far
  const s = stats(h, { logs: logs('2027-02-22', '2027-02-24', '2027-02-26', '2027-03-01', '2027-03-02', '2027-03-03', MON) });
  assert.equal(s.periodUnit, 'week');
  assert.equal(s.currentStreak, 2);
  assert.equal(s.doneToday, 'in-progress');
  assert.deepEqual(s.current, { state: 'in-progress', value: 1, target: 3 });
  assert.equal(cell(s, MON), 'done');
  assert.equal(cell(s, '2027-03-09'), 'off', 'an unticked day in a week still in progress');
  assert.equal(cell(s, T), 'in-progress');
  // Week of 15 Feb had no ticks: missed; its unticked days show missed
  assert.equal(cell(s, '2027-02-16'), 'missed');
  assert.equal(cell(s, '2027-02-23'), 'off', 'unticked day of a done week');
  // Sunday with 1 tick and 3 needed: impossible -> missed, streak broken
  const sun = stats(h, { logs: logs('2027-03-01', '2027-03-02', '2027-03-03', MON) }, '2027-03-14');
  assert.equal(sun.current.state, 'missed');
  assert.equal(sun.currentStreak, 0);
  // Reaching 3 mid-week: done, streak extends
  const done = stats(h, { logs: logs('2027-03-01', '2027-03-02', '2027-03-03', MON, '2027-03-09', T) });
  assert.equal(done.currentStreak, 2);
  assert.equal(done.doneToday, true);
});

test('perWeek: the partial first week counts only if done (never missed)', () => {
  const h = manual({ startDate: '2027-02-27', schedule: { type: 'perWeek', times: 3 } }); // a Saturday
  const s = stats(h, { logs: logs('2027-02-27', '2027-03-01', '2027-03-02', '2027-03-04') });
  assert.equal(cell(s, '2027-02-28'), 'off');
  assert.equal(s.currentStreak, 1);
  assert.equal(s.bestStreak, 1);
});

test('no_spend_day: past day with no spend done; today in progress, or missed once a spend exists', () => {
  const h = auto('no_spend_day');
  const entries = [spend('2027-03-07'), spend('2027-03-07', 500, { kind: 'income' })];
  const s = stats(h, { entries });
  assert.equal(cell(s, '2027-03-07'), 'missed');
  assert.equal(cell(s, '2027-03-08'), 'done');
  assert.equal(cell(s, '2027-03-09'), 'done');
  assert.equal(s.doneToday, 'in-progress');
  assert.equal(s.currentStreak, 2);
  const spent = stats(h, { entries: [...entries, spend(T)] });
  assert.equal(spent.doneToday, false);
  assert.equal(spent.currentStreak, 0);
});

test('no_spend_day ignores deleted, projected, future and hidden/deleted-account spends', () => {
  const h = auto('no_spend_day', {}, { startDate: '2027-03-01' });
  const entries = [
    spend('2027-03-08', 100, { deletedAt: '2027-03-08T00:00:00.000Z' }),
    spend('2027-03-08', 100, { projected: true }),
    spend('2027-03-09', 100, { accountId: 'hid' }),
    spend('2027-03-09', 100, { accountId: 'gone' }),
    spend('2027-03-12', 100),
  ];
  const s = stats(h, { entries });
  assert.equal(cell(s, '2027-03-08'), 'done');
  assert.equal(cell(s, '2027-03-09'), 'done');
  assert.equal(cell(s, '2027-03-12'), 'future');
});

test('log_daily: any entry that day counts, today included', () => {
  const h = auto('log_daily', {}, { startDate: '2027-03-08' });
  const s = stats(h, { entries: [spend(MON), spend(T, 100, { kind: 'transfer', toAccountId: 'sav' })] });
  assert.equal(cell(s, MON), 'done');
  assert.equal(cell(s, '2027-03-09'), 'missed');
  assert.equal(s.doneToday, true);
  assert.equal(s.currentStreak, 1);
});

test('weekly_spend_under: completed weeks judged on converted totals; current week in progress or missed once over', () => {
  const h = auto('weekly_spend_under', { amount: 5000, currency: 'GBP' }, { startDate: '2027-02-22' });
  const entries = [
    spend('2027-02-22', 3000), spend('2027-02-25', 2000), // exactly 50.00: done
    spend('2027-03-01', 3000), spend('2027-03-02', 250000, { accountId: 'inr', currency: 'INR' }), // 30 + 25 = 55: missed
    spend(MON, 1000),
  ];
  const s = stats(h, { entries });
  assert.equal(s.periodUnit, 'week');
  assert.equal(cell(s, '2027-02-24'), 'done');
  assert.equal(cell(s, '2027-03-03'), 'missed');
  assert.equal(cell(s, T), 'in-progress');
  assert.equal(cell(s, '2027-03-09'), 'in-progress');
  assert.equal(cell(s, '2027-03-12'), 'future');
  assert.deepEqual(s.current, { state: 'in-progress', value: 1000, target: 5000 });
  assert.equal(s.currentStreak, 0);
  assert.equal(s.bestStreak, 1);
  const over = stats(h, { entries: [...entries, spend(T, 4500)] });
  assert.equal(over.current.state, 'missed');
  assert.equal(over.doneToday, false);
});

test('weekly_spend_under with a category, resolved through the category resolver (unknown -> Other)', () => {
  const h = auto('weekly_spend_under', { amount: 2000, currency: 'GBP', categoryId: 'takeout' }, { startDate: '2027-03-01' });
  const entries = [spend('2027-03-01', 1500, { categoryId: 'takeout' }), spend('2027-03-02', 9000, { categoryId: 'groceries' })];
  assert.equal(cell(stats(h, { entries }), '2027-03-02'), 'done');
  const other = auto('weekly_spend_under', { amount: 2000, currency: 'GBP', categoryId: 'other' }, { startDate: '2027-03-01' });
  const s = stats(other, { entries: [spend('2027-03-01', 2500, { categoryId: 'no-such-category' })] });
  assert.equal(cell(s, '2027-03-02'), 'missed', 'an unknown category folds into Other');
});

test('category_limit_per_week: at most N spends in the category each week', () => {
  const h = auto('category_limit_per_week', { categoryId: 'takeout', maxCount: 2 }, { startDate: '2027-03-01' });
  const take = (d) => spend(d, 900, { categoryId: 'takeout' });
  const s = stats(h, { entries: [take('2027-03-01'), take('2027-03-02'), spend('2027-03-03'), take(MON)] });
  assert.equal(cell(s, '2027-03-04'), 'done');
  assert.deepEqual(s.current, { state: 'in-progress', value: 1, target: 2 });
  const over = stats(h, { entries: [take(MON), take(MON), take(T)] });
  assert.equal(over.current.state, 'missed');
});

test('save_monthly: transfers into savings/pot/deposit from outside count; moves between savings do not', () => {
  const h = auto('save_monthly', { amount: 20000, currency: 'GBP' }, { startDate: '2027-01-01' });
  const tr = (date, amount, from, to, o = {}) => ({ id: `t${++n}`, kind: 'transfer', date, accountId: from, toAccountId: to, amount, currency: 'GBP', ...o });
  const entries = [
    tr('2027-01-05', 20000, 'cur', 'sav'), // Jan: 200 -> done
    tr('2027-02-05', 10000, 'cur', 'pot'), tr('2027-02-06', 50000, 'sav', 'pot'), // Feb: 100 (internal move ignored) -> missed
    tr('2027-03-02', 5000, 'cur', 'sav'), tr('2027-03-03', 1000000, 'inr', 'sav', { currency: 'INR' }), // Mar: 50 + 100 = 150 so far
  ];
  const s = stats(h, { entries });
  assert.equal(s.periodUnit, 'month');
  assert.equal(cell(s, '2027-01-20'), 'done');
  assert.equal(cell(s, '2027-02-20'), 'missed');
  assert.deepEqual(s.current, { state: 'in-progress', value: 15000, target: 20000 });
  assert.equal(cell(s, T), 'in-progress');
  assert.equal(s.currentStreak, 0);
  assert.equal(s.bestStreak, 1);
  const done = stats(h, { entries: [...entries, tr(T, 5000, 'cur', 'sav')] });
  assert.equal(done.doneToday, true);
  assert.equal(done.currentStreak, 1);
});

test('no_new_paylater_month: a pay-later account created in the month misses it; unknown createdAt never counts', () => {
  const h = auto('no_new_paylater_month', {}, { startDate: '2027-01-01' });
  const accounts = [...ACC,
    { id: 'pl1', type: 'pay_later', currency: 'GBP', openingBalance: 0, createdAt: '2027-02-14T12:00:00.000Z' },
    { id: 'pl2', type: 'pay_later', currency: 'GBP', openingBalance: 0 },
    { id: 'cc', type: 'credit_card', currency: 'GBP', openingBalance: 0, createdAt: '2027-01-14T12:00:00.000Z' }];
  const s = stats(h, { accounts });
  assert.equal(cell(s, '2027-01-31'), 'done');
  assert.equal(cell(s, '2027-02-01'), 'missed');
  assert.equal(s.doneToday, 'in-progress');
  assert.equal(s.currentStreak, 0);
  assert.equal(s.bestStreak, 1);
  const now = stats(h, { accounts: [...accounts, { id: 'pl3', type: 'pay_later', currency: 'GBP', openingBalance: 0, createdAt: '2027-03-09T08:00:00.000Z' }] });
  assert.equal(now.doneToday, false);
});

test('month ends and leap years: February 2028 has 29 days', () => {
  const h = auto('no_new_paylater_month', {}, { startDate: '2028-01-01' });
  const s = stats(h, {}, '2028-03-02');
  assert.equal(cell(s, '2028-02-29'), 'done');
  assert.equal(cell(s, '2028-03-01'), 'in-progress');
  assert.equal(s.currentStreak, 2); // Jan + Feb
  const d = stats(manual({ startDate: '2028-02-27' }), { logs: logs('2028-02-27', '2028-02-28', '2028-02-29', '2028-03-01') }, '2028-03-01');
  assert.equal(d.currentStreak, 4);
});

test('a start date in the future: everything off until then, no streak', () => {
  const s = stats(manual({ startDate: '2027-03-12' }));
  assert.equal(s.doneToday, 'off');
  assert.equal(cell(s, '2027-03-12'), 'future');
  assert.equal(s.currentStreak, 0);
});

test('performance: 5,000 entries and a year of logs in well under a second per habit', () => {
  const entries = [];
  for (let i = 0; i < 5000; i++) entries.push(spend(addDays(T, -(i % 400)), 100 + i, { categoryId: i % 3 ? 'groceries' : 'takeout' }));
  const many = days(addDays(T, -365), 366).map((d) => log(d));
  const t0 = performance.now();
  for (const h of [manual(), auto('no_spend_day'), auto('weekly_spend_under', { amount: 5000, currency: 'GBP' }), auto('save_monthly', { amount: 100, currency: 'GBP' })]) {
    const s = stats(h, { entries, logs: many });
    assert.ok(Number.isFinite(s.completion30));
  }
  assert.ok(performance.now() - t0 < 1000);
});

test('todayHabits: live, unarchived habits relevant today, ordered by name', () => {
  const state = {
    habits: [
      manual({ id: 'a', name: 'zebra' }),
      manual({ id: 'b', name: 'Apple', schedule: { type: 'weekdays', days: [5] } }), // Saturday only: not today
      manual({ id: 'c', name: 'mango', archived: true }),
      auto('no_spend_day', {}, { id: 'd', name: 'Banana' }),
      manual({ id: 'e', name: 'Cherry', schedule: { type: 'perWeek', times: 2 } }),
      manual({ id: 'f', name: 'Later', startDate: '2027-04-01' }),
    ],
    habitLogs: [{ id: 'a:2027-03-10', habitId: 'a', date: T }],
    entries: [], accounts: ACC, settings: { rates },
  };
  const list = todayHabits(state, T);
  assert.deepEqual(list.map((x) => x.habit.name), ['Banana', 'Cherry', 'zebra']);
  assert.equal(list.find((x) => x.habit.id === 'a').stats.tickedToday, true);
});

// ---- save_monthly is NET saving: money into savings minus money taken back out to spendable accounts.
const SAV_ACC = [...ACC, { id: 'savi', name: 'SI', type: 'savings', currency: 'INR', openingBalance: 0 }];
const trf = (date, amount, from, to, o = {}) => ({ id: `t${++n}`, kind: 'transfer', date, accountId: from, toAccountId: to, amount, currency: 'GBP', ...o });
const saveH = () => auto('save_monthly', { amount: 20000, currency: 'GBP' }, { startDate: '2027-01-01' });

test('save_monthly net: in and back out in the same month is not saving', () => {
  const s = stats(saveH(), { accounts: SAV_ACC, entries: [trf('2027-01-05', 20000, 'cur', 'sav'), trf('2027-01-20', 20000, 'sav', 'cur')] });
  assert.equal(cell(s, '2027-01-15'), 'missed');
});

test('save_monthly net: a partial withdrawal reduces the month', () => {
  const s = stats(saveH(), { accounts: SAV_ACC, entries: [trf('2027-01-05', 30000, 'cur', 'sav'), trf('2027-01-20', 5000, 'sav', 'cur'), trf('2027-03-01', 30000, 'cur', 'pot'), trf('2027-03-02', 15000, 'pot', 'cur')] });
  assert.equal(cell(s, '2027-01-15'), 'done'); // 300 - 50 = 250
  assert.deepEqual(s.current, { state: 'in-progress', value: 15000, target: 20000 });
});

test('save_monthly net: cross-currency transfers use the amount that actually arrived or left', () => {
  // £150 sent from GBP current into an INR savings account; ₹20,000 arrived (toAmount), far from the
  // ₹15,000 today's rate (100) would give. Habit in INR: counts ₹20,000.
  const h = auto('save_monthly', { amount: 2000000, currency: 'INR' }, { startDate: '2027-01-01' });
  const s = stats(h, { accounts: SAV_ACC, entries: [trf('2027-03-02', 15000, 'cur', 'savi', { toAmount: 2000000 })] });
  assert.equal(s.current.value, 2000000);
  assert.equal(s.doneToday, true);
  // Taking ₹5,000 out of the INR savings into GBP current (toAmount £40): leaves ₹5,000.
  const w = stats(h, { accounts: SAV_ACC, entries: [trf('2027-03-02', 15000, 'cur', 'savi', { toAmount: 2000000 }), trf('2027-03-05', 500000, 'savi', 'cur', { currency: 'INR', toAmount: 4000 })] });
  assert.equal(w.current.value, 1500000);
});

test('save_monthly net: moves between two savings accounts net to zero', () => {
  const s = stats(saveH(), { accounts: SAV_ACC, entries: [trf('2027-03-02', 50000, 'sav', 'pot'), trf('2027-03-03', 50000, 'pot', 'sav')] });
  assert.equal(s.current.value, 0);
});

// ---- no_new_paylater_month uses the local creation day.
test('no_new_paylater_month: createdOn (local date) wins; createdAt falls back to the local date of this device', () => {
  const h = auto('no_new_paylater_month', {}, { startDate: '2027-01-01' });
  const at = '2027-01-31T19:00:00.000Z'; // 00:30 on 1 Feb in India, 11:00 on 31 Jan in Los Angeles
  const prev = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Kolkata';
    let s = stats(h, { accounts: [...ACC, { id: 'pl', type: 'pay_later', currency: 'GBP', openingBalance: 0, createdAt: at }] });
    assert.equal(cell(s, '2027-01-20'), 'done');
    assert.equal(cell(s, '2027-02-20'), 'missed');
    s = stats(h, { accounts: [...ACC, { id: 'pl', type: 'pay_later', currency: 'GBP', openingBalance: 0, createdAt: at, createdOn: '2027-02-01' }] });
    assert.equal(cell(s, '2027-02-20'), 'missed');
    process.env.TZ = 'America/Los_Angeles';
    s = stats(h, { accounts: [...ACC, { id: 'pl', type: 'pay_later', currency: 'GBP', openingBalance: 0, createdAt: at }] });
    assert.equal(cell(s, '2027-01-20'), 'missed');
    assert.equal(cell(s, '2027-02-20'), 'done');
    // createdOn was written by a device in India: the 1 Feb it recorded is kept everywhere.
    s = stats(h, { accounts: [...ACC, { id: 'pl', type: 'pay_later', currency: 'GBP', openingBalance: 0, createdAt: at, createdOn: '2027-02-01' }] });
    assert.equal(cell(s, '2027-01-20'), 'done');
    assert.equal(cell(s, '2027-02-20'), 'missed');
  } finally {
    if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
  }
});

// ---- week/month habits list their periods in the heatmap window (for a text summary by week/month).
test('periods84: the week (or month) states behind the heatmap', () => {
  const s = stats(manual({ schedule: { type: 'perWeek', times: 2 }, startDate: '2027-02-01' }), { logs: logs('2027-02-01', '2027-02-02', '2027-02-08') });
  assert.equal(s.periods84.length, 12);
  assert.deepEqual(s.periods84.slice(-6).map((p) => p.state), ['done', 'missed', 'missed', 'missed', 'missed', 'in-progress']);
  assert.equal(s.periods84[0].state, 'off');
  assert.equal(stats(manual()).periods84, undefined);
});
