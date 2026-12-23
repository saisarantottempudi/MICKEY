// Habit + habit-log validation shared by backup import and sync (js/backup-validate.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncRecordProblems, validateBackup } from '../js/backup-validate.js';

const TS = '2027-03-10T10:00:00.000Z';
const habit = (o = {}) => ({ id: 'h1', name: 'Walk', icon: 'walk', kind: 'manual', startDate: '2027-03-01', schedule: { type: 'daily' }, createdAt: TS, updatedAt: TS, ...o });
const autoHabit = (template, params = {}, o = {}) => habit({ kind: 'auto', schedule: undefined, rule: { template, params }, ...o });
const hlog = (o = {}) => ({ id: 'h1:2027-03-09', habitId: 'h1', date: '2027-03-09', updatedAt: TS, ...o });
const ok = (s, r) => assert.deepEqual(syncRecordProblems(s, r), [], JSON.stringify(r));
const bad = (s, r) => assert.ok(syncRecordProblems(s, r).length > 0, `expected a problem: ${JSON.stringify(r)}`);

test('habits: well-formed manual and auto habits pass', () => {
  ok('habits', habit());
  ok('habits', habit({ schedule: { type: 'weekdays', days: [0, 2, 4] } }));
  ok('habits', habit({ schedule: { type: 'perWeek', times: 7 }, archived: true }));
  ok('habits', autoHabit('no_spend_day'));
  ok('habits', autoHabit('log_daily'));
  ok('habits', autoHabit('weekly_spend_under', { amount: 5000, currency: 'GBP' }));
  ok('habits', autoHabit('weekly_spend_under', { amount: 500000, currency: 'INR', categoryId: 'takeout' }));
  ok('habits', autoHabit('category_limit_per_week', { categoryId: 'takeout', maxCount: 0 }));
  ok('habits', autoHabit('save_monthly', { amount: 10000, currency: 'GBP' }));
  ok('habits', autoHabit('no_new_paylater_month'));
  ok('habits', habit({ someFutureField: 'harmless' }));
  ok('habits', habit({ deletedAt: TS }));
});

test('habits: malformed habits are refused', () => {
  bad('habits', habit({ name: '' }));
  bad('habits', habit({ name: '   ' }));
  bad('habits', habit({ name: 'x'.repeat(41) }));
  bad('habits', habit({ icon: 'rocket' }));
  bad('habits', habit({ kind: 'other' }));
  bad('habits', habit({ startDate: '2027-02-30' }));
  bad('habits', habit({ startDate: undefined }));
  bad('habits', habit({ archived: 'yes' }));
  bad('habits', habit({ schedule: undefined }));
  bad('habits', habit({ schedule: { type: 'hourly' } }));
  bad('habits', habit({ schedule: { type: 'weekdays', days: [] } }));
  bad('habits', habit({ schedule: { type: 'weekdays', days: [7] } }));
  bad('habits', habit({ schedule: { type: 'weekdays', days: [1, 1] } }));
  bad('habits', habit({ schedule: { type: 'weekdays', days: [1.5] } }));
  bad('habits', habit({ schedule: { type: 'perWeek', times: 0 } }));
  bad('habits', habit({ schedule: { type: 'perWeek', times: 8 } }));
  bad('habits', autoHabit('mystery'));
  bad('habits', autoHabit('weekly_spend_under', { amount: 0, currency: 'GBP' }));
  bad('habits', autoHabit('weekly_spend_under', { amount: 12.5, currency: 'GBP' }));
  bad('habits', autoHabit('weekly_spend_under', { amount: '5000', currency: 'GBP' }));
  bad('habits', autoHabit('weekly_spend_under', { amount: 5000, currency: 'USD' }));
  bad('habits', autoHabit('weekly_spend_under', { amount: 5000, currency: 'GBP', categoryId: 7 }));
  bad('habits', autoHabit('category_limit_per_week', { maxCount: 2 }));
  bad('habits', autoHabit('category_limit_per_week', { categoryId: 'takeout', maxCount: -1 }));
  bad('habits', autoHabit('category_limit_per_week', { categoryId: 'takeout', maxCount: 1000 }));
  bad('habits', autoHabit('save_monthly', { amount: -5, currency: 'GBP' }));
  bad('habits', habit({ kind: 'auto', rule: null }));
  bad('habits', JSON.parse('{"id":"h1","name":"W","icon":"walk","kind":"manual","startDate":"2027-03-01","schedule":{"type":"daily","__proto__":{"x":1}},"updatedAt":"2027-03-10T10:00:00.000Z"}'));
  bad('habits', habit({ isDemo: true }));
  bad('habits', habit({ id: '__proto__' }));
  bad('habits', habit({ id: 'a:b' }));
});

test('habit logs: id must be <habitId>:<date> with a real date', () => {
  ok('habitLogs', hlog());
  ok('habitLogs', hlog({ deletedAt: TS }));
  bad('habitLogs', hlog({ id: 'h2:2027-03-09' }));
  bad('habitLogs', hlog({ id: 'h1:2027-03-08' }));
  bad('habitLogs', hlog({ date: '2027-02-30', id: 'h1:2027-02-30' }));
  bad('habitLogs', hlog({ habitId: undefined }));
  bad('habitLogs', hlog({ habitId: '' , id: ':2027-03-09' }));
  bad('habitLogs', hlog({ isDemo: true }));
  bad('habitLogs', hlog({ updatedAt: 'yesterday' }));
});

const base = { version: 1, exportedAt: TS, accounts: [], entries: [], rules: [], goals: [], settings: [] };

test('backup: an old backup without habit arrays still imports', () => {
  const v = validateBackup(JSON.stringify(base));
  assert.equal(v.ok, true);
  assert.deepEqual(v.backup.habits, []);
  assert.deepEqual(v.backup.habitLogs, []);
  assert.equal(v.counts.habits, 0);
});

test('backup: habits and logs are validated, counted, and logs must point at a habit in the file', () => {
  const v = validateBackup(JSON.stringify({ ...base, habits: [habit(), autoHabit('no_spend_day', {}, { id: 'h2' })], habitLogs: [hlog()] }));
  assert.equal(v.ok, true, v.errors.join());
  assert.equal(v.counts.habits, 2);
  const orphan = validateBackup(JSON.stringify({ ...base, habits: [], habitLogs: [hlog()] }));
  assert.equal(orphan.ok, false);
  assert.match(orphan.errors[0], /Habit tick 1: habit not in this file/);
  const broken = validateBackup(JSON.stringify({ ...base, habits: [habit({ icon: 'nope' })], habitLogs: [] }));
  assert.equal(broken.ok, false);
  assert.match(broken.errors[0], /^Habit 1: /);
  const notList = validateBackup(JSON.stringify({ ...base, habits: {} }));
  assert.equal(notList.ok, false);
});

test('accounts: createdOn is optional (old data fine) and must be a real date when present', () => {
  const acc = (o = {}) => ({ id: 'a1', name: 'Plan', type: 'pay_later', currency: 'GBP', openingBalance: 0, updatedAt: TS, ...o });
  ok('accounts', acc());
  ok('accounts', acc({ createdAt: TS, createdOn: '2027-02-01' }));
  bad('accounts', acc({ createdOn: '2027-02-30' }));
  bad('accounts', acc({ createdOn: 20270201 }));
  const file = (a) => JSON.stringify({ version: 1, exportedAt: TS, accounts: [a], entries: [], rules: [], goals: [], settings: [] });
  assert.equal(validateBackup(file(acc({ createdOn: '2027-02-01' }))).ok, true);
  assert.equal(validateBackup(file(acc())).ok, true);
  assert.equal(validateBackup(file(acc({ createdOn: 'soon' }))).ok, false);
});
