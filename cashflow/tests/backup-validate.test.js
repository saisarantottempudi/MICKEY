import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBackup } from '../js/backup-validate.js';
import { demoData } from '../js/seed-demo.js';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';

const TODAY = '2027-01-10';
const base = () => {
  const d = demoData(TODAY);
  return {
    version: 1, exportedAt: '2027-01-10T10:00:00.000Z',
    accounts: d.accounts, entries: d.entries, rules: d.rules, goals: d.goals, habits: d.habits ?? [], habitLogs: d.habitLogs ?? [],
    spaces: d.spaces, boards: d.boards, tasks: d.tasks,
    settings: [{ id: 'displayCurrency', value: 'GBP' }, { id: 'theme', value: 'dark' }],
  };
};
const withChange = (fn) => { const b = structuredClone(base()); fn(b); return JSON.stringify(b); };
const rejects = (text, re) => {
  const r = validateBackup(text);
  assert.equal(r.ok, false, `expected reject for ${re}`);
  assert.ok(r.errors.length >= 1);
  assert.ok(r.errors.some((m) => re.test(m)), `no error matching ${re}: ${JSON.stringify(r.errors)}`);
};

test('validateBackup: demo-shaped backup is valid, counts are real record counts', () => {
  const b = base();
  const r = validateBackup(JSON.stringify(b));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.counts, { accounts: b.accounts.length, entries: b.entries.length, rules: b.rules.length, goals: b.goals.length, habits: b.habits.length, spaces: 1, boards: 1, tasks: 5 });
});

test('validateBackup: not JSON, wrong version, missing arrays, non-object', () => {
  rejects('not json', /isn’t a MICKEY backup/);
  rejects('null', /isn’t a MICKEY backup/);
  rejects(JSON.stringify({ version: 2, accounts: [], entries: [], rules: [], goals: [], settings: [] }), /isn’t a MICKEY backup/);
  rejects(withChange((b) => { delete b.entries; }), /isn’t a MICKEY backup/);
  rejects(withChange((b) => { b.goals = {}; }), /isn’t a MICKEY backup/);
});

test('validateBackup: ids must be unique non-empty strings per store', () => {
  rejects(withChange((b) => { b.entries[3].id = 7; }), /Entry 4: missing id/);
  rejects(withChange((b) => { b.entries[3].id = b.entries[0].id; }), /Entry 4: duplicate id/);
  rejects(withChange((b) => { b.accounts.push(null); }), /Account 9: not a record/);
});

test('validateBackup: accounts are checked field by field', () => {
  rejects(withChange((b) => { b.accounts[0].type = 'crypto'; }), /Account 1: unknown account type/);
  rejects(withChange((b) => { b.accounts[0].currency = 'USD'; }), /Account 1: currency must be GBP or INR/);
  rejects(withChange((b) => { b.accounts[0].openingBalance = 12.5; }), /Account 1: opening balance must be a whole number/);
  rejects(withChange((b) => { b.accounts[0].openingBalance = '100'; }), /Account 1: opening balance must be a whole number/);
  rejects(withChange((b) => { b.accounts[0].name = '  '; }), /Account 1: name is missing/);
  rejects(withChange((b) => { b.accounts[5].parentId = 'nope'; }), /Account 6: parent account not in this file/);
  rejects(withChange((b) => { b.accounts[4].maturesToAccountId = 'nope'; }), /Account 5: maturity account not in this file/);
  rejects(withChange((b) => { b.accounts[2].statementDay = 40; }), /Account 3: statement day must be 1 to 28/);
  rejects(withChange((b) => { b.accounts[3].instalments[0].amount = -1; }), /Account 4: instalment 1/);
});

test('validateBackup: entries are checked field by field', () => {
  rejects(withChange((b) => { b.entries[11].amount = '100'; }), /Entry 12: amount must be a whole number of (pence|paise) above zero/);
  rejects(withChange((b) => { b.entries[11].amount = 1.5; }), /Entry 12: amount must be a whole number/);
  rejects(withChange((b) => { b.entries[11].amount = -100; }), /Entry 12: amount must be a whole number/);
  rejects(withChange((b) => { b.entries[11].amount = 2 ** 60; }), /Entry 12: amount must be a whole number/);
  rejects(withChange((b) => { b.entries[11].kind = 'refund'; }), /Entry 12: kind must be spend, income or transfer/);
  rejects(withChange((b) => { b.entries[11].currency = 'EUR'; }), /Entry 12: currency must be GBP or INR/);
  rejects(withChange((b) => { b.entries[11].date = '2027-02-30'; }), /Entry 12: date must be a real date/);
  rejects(withChange((b) => { b.entries[11].accountId = 'ghost'; }), /Entry 12: account not in this file/);
  rejects(withChange((b) => { b.entries[11].categoryId = 5; }), /Entry 12: category must be text/);
  const t = base().entries.findIndex((e) => e.kind === 'transfer');
  assert.ok(t >= 0, 'demo has a transfer');
  rejects(withChange((b) => { b.entries[t].toAccountId = 'ghost'; }), new RegExp(`Entry ${t + 1}: destination account not in this file`));
  rejects(withChange((b) => { b.entries[t].toAccountId = b.entries[t].accountId; }), new RegExp(`Entry ${t + 1}: destination account not in this file`));
  rejects(withChange((b) => { b.entries[t].toAmount = 0; }), new RegExp(`Entry ${t + 1}: amount received must be a whole number`));
});

test('validateBackup: rules, goals and settings are checked', () => {
  rejects(withChange((b) => { b.rules[0].amount = 0; }), /Repeating item 1: amount must be a whole number/);
  rejects(withChange((b) => { b.rules[0].frequency = 'daily'; }), /Repeating item 1: repeat must be weekly, monthly or yearly/);
  rejects(withChange((b) => { b.rules[0].startDate = 'soon'; }), /Repeating item 1: start date must be a real date/);
  rejects(withChange((b) => { b.rules[0].accountId = 'ghost'; }), /Repeating item 1: account not in this file/);
  rejects(withChange((b) => { b.goals[0].targetAmount = 0; }), /Goal 1: target must be a whole number/);
  rejects(withChange((b) => { b.goals[0].accountIds = ['ghost']; }), /Goal 1: linked account not in this file/);
  rejects(withChange((b) => { b.goals[0].name = ''; }), /Goal 1: name is missing/);
  rejects(withChange((b) => { b.settings.push({ value: 1 }); }), /Setting 3: missing id/);
  rejects(withChange((b) => { b.settings.push({ id: 'displayCurrency', value: 'USD' }); }), /Setting 3: duplicate id/);
  rejects(withChange((b) => { b.settings[0].value = 'USD'; }), /Setting 1: display currency must be GBP or INR/);
});

test('validateBackup: prototype keys anywhere reject the file', () => {
  const text = JSON.stringify(base()).replace('"isDemo":true', '"__proto__":{"x":1},"isDemo":true');
  rejects(text, /unexpected field/);
  rejects(withChange((b) => { b.settings.push({ id: 'constructor', value: 1 }); }), /unexpected field|Setting 3/);
});

test('validateBackup: rates in the file are dropped, not counted, never applied', () => {
  const text = withChange((b) => { b.settings.push({ id: 'rates', value: { GBP_INR: 999 } }); });
  const r = validateBackup(text);
  assert.equal(r.ok, true);
  assert.ok(!r.backup.settings.some((s) => s.id === 'rates'));
});

test('validateBackup: reports at most a few messages, numbered from 1', () => {
  const r = validateBackup(withChange((b) => { for (const e of b.entries) e.amount = 'x'; }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.length <= 5);
  assert.match(r.errors[0], /^Entry 1:/);
});

test('store.exportJson -> validateBackup ok; importJson rejects invalid files before touching data', async () => {
  const s = await createStore(await openDb(`bv-${Math.random()}`));
  await s.loadDemo(TODAY);
  const json = s.exportJson();
  const r = validateBackup(json);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.counts, { accounts: s.state.accounts.length, entries: s.state.entries.length, rules: s.state.rules.length, goals: s.state.goals.length, habits: (s.state.habits ?? []).length, spaces: 1, boards: 1, tasks: 5 });

  const before = JSON.stringify(s.state);
  const bad = JSON.parse(json); bad.entries[0].amount = '100';
  await assert.rejects(s.importJson(JSON.stringify(bad)), (e) => /InvalidBackup/.test(e.message) && e.errors?.[0]?.startsWith('Entry 1:'));
  assert.equal(JSON.stringify(s.state), before);

  // A rates setting in the file never replaces this device's rates.
  await s.setSetting('rates', { GBP_INR: 118, asOf: TODAY, source: 'api', stale: false });
  const withRates = JSON.parse(json); withRates.settings.push({ id: 'rates', value: { GBP_INR: 999, asOf: TODAY, source: 'api', stale: false } });
  await s.importJson(JSON.stringify(withRates));
  assert.equal(s.state.settings.rates.GBP_INR, 118);
});
