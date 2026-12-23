// Habits screen / Home card view-models and the add/edit form validation (js/ui/habits-vm.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  habitsViewModel, habitFromForm, scheduleText, streakText, statusFor, heatmapSummary, editableDays, homeHabitsVm, STARTERS, TEMPLATE_INFO,
} from '../js/ui/habits-vm.js';
import { HABIT_TEMPLATES } from '../js/models.js';

const T = '2027-03-10'; // Wednesday
const rates = { GBP_INR: 100, asOf: T, source: 'api', stale: false };
const manual = (o = {}) => ({ id: 'm1', name: 'Walk', icon: 'walk', kind: 'manual', startDate: '2027-03-01', schedule: { type: 'daily' }, ...o });
const auto = (template, params = {}, o = {}) => ({ id: 'a1', name: 'Auto', icon: 'coin', kind: 'auto', startDate: '2027-03-01', rule: { template, params }, ...o });
const state = (o = {}) => ({ habits: [], habitLogs: [], entries: [], accounts: [], settings: { rates, displayCurrency: 'GBP' }, ...o });
const form = (o = {}) => ({ kind: 'manual', name: 'Read', icon: 'book', startDate: T, scheduleType: 'daily', days: [], times: '3', template: null, amountText: '', currency: 'GBP', categoryId: '', maxCountText: '', ...o });
const fails = (f, st, field, re) => assert.throws(() => habitFromForm(f, st, T), (e) => e.field === field && re.test(e.message));

test('every template has a title and a one-line description', () => {
  for (const t of HABIT_TEMPLATES) {
    assert.ok(TEMPLATE_INFO[t]?.title, t);
    assert.ok(TEMPLATE_INFO[t]?.description.length < 90, t);
  }
});

test('scheduleText', () => {
  const s = {};
  assert.equal(scheduleText(manual(), s), 'Every day');
  assert.equal(scheduleText(manual({ schedule: { type: 'weekdays', days: [4, 0, 2] } }), s), 'Mon, Wed, Fri');
  assert.equal(scheduleText(manual({ schedule: { type: 'weekdays', days: [0, 1, 2, 3, 4] } }), s), 'Weekdays');
  assert.equal(scheduleText(manual({ schedule: { type: 'weekdays', days: [5, 6] } }), s), 'Weekends');
  assert.equal(scheduleText(manual({ schedule: { type: 'perWeek', times: 1 } }), s), 'Once a week');
  assert.equal(scheduleText(manual({ schedule: { type: 'perWeek', times: 3 } }), s), '3 times a week');
  assert.equal(scheduleText(auto('no_spend_day'), s), 'Days with no spending');
  assert.equal(scheduleText(auto('weekly_spend_under', { amount: 5000, currency: 'GBP' }), s), 'Spend at most £50.00 a week');
  assert.equal(scheduleText(auto('weekly_spend_under', { amount: 500000, currency: 'INR', categoryId: 'takeout' }), s), 'Spend at most ₹5,000.00 a week on Takeout');
  assert.equal(scheduleText(auto('category_limit_per_week', { categoryId: 'takeout', maxCount: 2 }), s), 'Takeout at most 2 times a week');
  assert.equal(scheduleText(auto('category_limit_per_week', { categoryId: 'takeout', maxCount: 0 }), s), 'No Takeout spending each week');
  assert.equal(scheduleText(auto('save_monthly', { amount: 20000, currency: 'GBP' }), s), 'Save £200.00 every month');
  assert.equal(scheduleText(auto('no_new_paylater_month'), s), 'No new pay-later plans each month');
});

test('streakText and statusFor', () => {
  assert.equal(streakText(0, 'day'), 'No streak yet');
  assert.equal(streakText(1, 'day'), '1-day streak');
  assert.equal(streakText(12, 'day'), '12-day streak');
  assert.equal(streakText(3, 'week'), '3-week streak');
  assert.equal(streakText(2, 'month'), '2-month streak');
  const st = (doneToday, current = null) => ({ doneToday, current, periodUnit: current ? 'week' : 'day' });
  assert.equal(statusFor(auto('no_spend_day'), st(true)).label, 'Done');
  assert.equal(statusFor(auto('no_spend_day'), st('in-progress')).label, 'On track');
  assert.equal(statusFor(auto('no_spend_day'), st(false)).label, 'Missed');
  assert.equal(statusFor(auto('log_daily'), st('in-progress')).label, 'In progress');
  const weekly = auto('weekly_spend_under', { amount: 5000, currency: 'GBP' });
  const s1 = statusFor(weekly, st('in-progress', { state: 'in-progress', value: 1234, target: 5000 }));
  assert.equal(s1.label, 'On track');
  assert.equal(s1.detail, '£12.34 of £50.00 spent this week');
  const save = auto('save_monthly', { amount: 20000, currency: 'GBP' });
  assert.equal(statusFor(save, { doneToday: 'in-progress', current: { state: 'in-progress', value: 15000, target: 20000 }, periodUnit: 'month' }).detail, '£150.00 of £200.00 saved this month (net)');
  const pw = manual({ schedule: { type: 'perWeek', times: 3 } });
  assert.equal(statusFor(pw, { doneToday: 'in-progress', current: { state: 'in-progress', value: 2, target: 3 }, periodUnit: 'week' }).detail, '2 of 3 this week');
  assert.equal(statusFor(manual(), st('off')).label, 'Rest day');
});

test('habitsViewModel: sorted by name, archived hidden unless asked, empty state + starters', () => {
  const empty = habitsViewModel(state(), T);
  assert.equal(empty.isEmpty, true);
  assert.equal(STARTERS.length, 3);
  assert.deepEqual(STARTERS.map((s) => s.name), ['Daily walk', 'No-spend day', 'Save every month']);
  const st = state({ habits: [manual({ id: 'b', name: 'zen' }), manual({ id: 'a', name: 'Art' }), manual({ id: 'c', name: 'Old', archived: true }), { ...manual({ id: 'd', name: 'Gone' }), deletedAt: '2027-03-01T00:00:00.000Z' }] });
  const vm = habitsViewModel(st, T);
  assert.equal(vm.isEmpty, false);
  assert.deepEqual(vm.cards.map((c) => c.name), ['Art', 'zen']);
  assert.equal(vm.archivedCount, 1);
  assert.deepEqual(habitsViewModel(st, T, { showArchived: true }).cards.map((c) => c.name), ['Art', 'Old', 'zen']);
  const card = vm.cards[0];
  assert.equal(card.kindLabel, 'Manual');
  assert.equal(card.scheduleText, 'Every day');
  assert.equal(card.streakText, 'No streak yet');
  assert.equal(card.completionText, '0%');
  assert.match(card.heatmapLabel, /^Art, last 12 weeks: /);
  // only archived habits: not the empty state (there is something to show), but no cards by default
  const onlyArchived = habitsViewModel(state({ habits: [manual({ archived: true })] }), T);
  assert.equal(onlyArchived.isEmpty, false);
  assert.equal(onlyArchived.cards.length, 0);
});

test('heatmapSummary counts each state and names the streak', () => {
  const last84 = [...Array(84)].map((_, i) => ({ date: `d${i}`, state: i < 10 ? 'done' : i < 13 ? 'missed' : i < 80 ? 'off' : 'future' }));
  assert.equal(heatmapSummary({ last84, currentStreak: 4, periodUnit: 'day' }), '10 done, 3 missed, 67 off. 4-day streak.');
});

test('editableDays: today and the 13 days before, from the start date, scheduled days only', () => {
  const h = manual({ startDate: '2027-03-01', schedule: { type: 'weekdays', days: [0, 2, 4] } });
  const list = editableDays(h, [{ id: 'm1:2027-03-08', habitId: 'm1', date: '2027-03-08' }], T);
  assert.equal(list[0].date, T, 'newest first');
  assert.equal(list.length, 14);
  assert.equal(list.at(-1).date, '2027-02-25');
  const mon = list.find((d) => d.date === '2027-03-08');
  assert.deepEqual([mon.ticked, mon.editable], [true, true]);
  assert.equal(list.find((d) => d.date === '2027-03-09').editable, false, 'Tuesday is not scheduled');
  assert.equal(list.find((d) => d.date === '2027-02-26').editable, false, 'before the start date');
  assert.equal(editableDays(manual({ schedule: { type: 'perWeek', times: 2 } }), [], T).find((d) => d.date === '2027-03-09').editable, true);
});

test('habitFromForm: manual habits', () => {
  assert.deepEqual(habitFromForm(form({ name: '  Read  books ' }), state(), T),
    { kind: 'manual', name: 'Read books', icon: 'book', startDate: T, schedule: { type: 'daily' } });
  assert.deepEqual(habitFromForm(form({ scheduleType: 'weekdays', days: [4, 0] }), state(), T).schedule, { type: 'weekdays', days: [0, 4] });
  assert.deepEqual(habitFromForm(form({ scheduleType: 'perWeek', times: '3' }), state(), T).schedule, { type: 'perWeek', times: 3 });
  fails(form({ name: ' ' }), state(), 'name', /Enter a name/);
  fails(form({ name: 'x'.repeat(41) }), state(), 'name', /40 characters/);
  fails(form({ name: 'WALK' }), state({ habits: [manual()] }), 'name', /already a habit called Walk/);
  assert.ok(habitFromForm(form({ name: 'walk' }), state({ habits: [manual()] }), T, 'm1'), 'editing itself is fine');
  assert.ok(habitFromForm(form({ name: 'walk' }), state({ habits: [{ ...manual(), deletedAt: '2027-01-01T00:00:00.000Z' }] }), T), 'deleted names are free');
  fails(form({ scheduleType: 'weekdays', days: [] }), state(), 'days', /Pick at least one day/);
  fails(form({ scheduleType: 'perWeek', times: '8' }), state(), 'times', /1 to 7/);
  fails(form({ scheduleType: 'perWeek', times: '2.5' }), state(), 'times', /1 to 7/);
  fails(form({ icon: 'rocket' }), state(), 'icon', /Pick an icon/);
  fails(form({ startDate: '2027-02-30' }), state(), 'startDate', /real start date/);
});

test('habitFromForm: auto money habits use strict amounts and the currency chip', () => {
  const a = (o) => form({ kind: 'auto', template: 'weekly_spend_under', amountText: '50', ...o });
  assert.deepEqual(habitFromForm(a(), state(), T), { kind: 'auto', name: 'Read', icon: 'book', startDate: T, rule: { template: 'weekly_spend_under', params: { amount: 5000, currency: 'GBP' } } });
  assert.deepEqual(habitFromForm(a({ amountText: '₹1,00,000', currency: 'INR', categoryId: 'takeout' }), state(), T).rule.params, { amount: 10000000, currency: 'INR', categoryId: 'takeout' });
  fails(a({ amountText: '' }), state(), 'amount', /Enter an amount/);
  fails(a({ amountText: '12,50' }), state(), 'amount', /point for pence/);
  fails(a({ amountText: '-5' }), state(), 'amount', /Enter an amount/);
  fails(a({ amountText: '£50', currency: 'INR' }), state(), 'amount', /switch the currency/);
  fails(a({ currency: 'USD' }), state(), 'currency', /pounds or rupees/);
  assert.deepEqual(habitFromForm(form({ kind: 'auto', template: 'save_monthly', amountText: '200.5' }), state(), T).rule.params, { amount: 20050, currency: 'GBP' });
  assert.deepEqual(habitFromForm(form({ kind: 'auto', template: 'category_limit_per_week', categoryId: 'takeout', maxCountText: '2' }), state(), T).rule.params, { categoryId: 'takeout', maxCount: 2 });
  fails(form({ kind: 'auto', template: 'category_limit_per_week', categoryId: '', maxCountText: '2' }), state(), 'category', /Pick a category/);
  fails(form({ kind: 'auto', template: 'category_limit_per_week', categoryId: 'takeout', maxCountText: 'two' }), state(), 'maxCount', /0 to 99/);
  assert.deepEqual(habitFromForm(form({ kind: 'auto', template: 'no_spend_day' }), state(), T).rule, { template: 'no_spend_day', params: {} });
  fails(form({ kind: 'auto', template: 'nope' }), state(), 'template', /Pick a money habit/);
});

test('homeHabitsVm: today’s habits with tick state and live status; empty -> prompt', () => {
  assert.deepEqual(homeHabitsVm(state(), T), { items: [], hasHabits: false });
  const st = state({
    habits: [manual(), auto('no_spend_day', {}, { name: 'No spend' }), manual({ id: 'x', name: 'Sat only', schedule: { type: 'weekdays', days: [5] } })],
    habitLogs: [{ id: 'm1:2027-03-10', habitId: 'm1', date: T }],
  });
  const vm = homeHabitsVm(st, T);
  assert.equal(vm.hasHabits, true);
  assert.deepEqual(vm.items.map((i) => [i.name, i.kind, i.ticked, i.status.label]), [['No spend', 'auto', false, 'On track'], ['Walk', 'manual', true, 'Done']]);
});

import { habitCard } from '../js/ui/habits-vm.js';
test('habitCard best streak text: plural units, none yet', () => {
  const s = (bestStreak, periodUnit) => ({ bestStreak, periodUnit, currentStreak: 0, completion30: 0, completion30Days: 0, doneToday: 'in-progress', current: null, last84: [] });
  assert.equal(habitCard(manual(), s(14, 'day'), {}).bestText, 'Best: 14 days');
  assert.equal(habitCard(manual(), s(1, 'week'), {}).bestText, 'Best: 1 week');
  assert.equal(habitCard(manual(), s(0, 'day'), {}).bestText, 'No best yet');
});

test('habitFromForm: a clash that came from sync does not block editing; renaming into one does', () => {
  const st = state({ habits: [manual(), manual({ id: 'm2', name: 'walk' }), manual({ id: 'm3', name: 'Read' })] });
  assert.equal(habitFromForm(form({ name: 'walk', icon: 'run' }), st, T, 'm2').icon, 'run', 'keeps its own name');
  assert.equal(habitFromForm(form({ name: 'Walk' }), st, T, 'm2').name, 'Walk', 'own name, other case');
  assert.throws(() => habitFromForm(form({ name: 'read' }), st, T, 'm2'), (e) => e.field === 'name');
  assert.throws(() => habitFromForm(form({ name: 'Walk' }), st, T, 'm3'), (e) => e.field === 'name');
});

test('save_monthly status says the saving is net', () => {
  const save = auto('save_monthly', { amount: 20000, currency: 'GBP' });
  assert.equal(statusFor(save, { doneToday: 'in-progress', current: { state: 'in-progress', value: 15000, target: 20000 }, periodUnit: 'month' }).detail, '£150.00 of £200.00 saved this month (net)');
});

test('heatmapSummary counts weeks (or months) for week/month habits', () => {
  const last84 = [...Array(84)].map((_, i) => ({ date: `d${i}`, state: 'done' }));
  const periods84 = [...['off', 'off', 'done', 'done', 'done', 'missed', 'done', 'missed', 'done', 'done', 'done'].map((state) => ({ state })), { state: 'in-progress' }];
  assert.equal(heatmapSummary({ last84, periods84, currentStreak: 3, periodUnit: 'week' }), '7 weeks done, 2 missed, 2 off. 3-week streak.');
  assert.equal(heatmapSummary({ last84, periods84: [{ state: 'done' }, { state: 'missed' }, { state: 'in-progress' }], currentStreak: 0, periodUnit: 'month' }), '1 month done, 1 missed, 0 off. No streak yet.');
});
