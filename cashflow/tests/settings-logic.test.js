import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bufferSetting, effectiveBuffer, bufferMigration, bufferFromForm,
  parseRate, manualRates, clearManualRates, rateStatus, backupSummary, RATE_MAX,
} from '../js/settings-logic.js';
import { FALLBACK_RATES } from '../js/fx.js';

const rates = { GBP_INR: 100, asOf: '2027-01-09', source: 'api', stale: false };

test('bufferSetting: legacy number assumes the display currency; new shape kept', () => {
  assert.deepEqual(bufferSetting({ buffer: 5000, displayCurrency: 'INR' }), { amount: 5000, currency: 'INR' });
  assert.deepEqual(bufferSetting({ buffer: 5000, bufferCurrency: 'GBP', displayCurrency: 'INR' }), { amount: 5000, currency: 'GBP' });
  assert.deepEqual(bufferSetting({}), { amount: 0, currency: 'GBP' });
  for (const bad of [NaN, -5, 'x', null, Infinity, 1.5]) {
    assert.equal(bufferSetting({ buffer: bad }).amount, 0);
  }
  assert.equal(bufferSetting({ buffer: 100, bufferCurrency: 'USD', displayCurrency: 'GBP' }).currency, 'GBP');
});

test('effectiveBuffer: converts the stored buffer into the display currency', () => {
  const s = { buffer: 50000, bufferCurrency: 'GBP', displayCurrency: 'GBP', rates };
  assert.equal(effectiveBuffer(s, 'GBP', rates), 50000);
  assert.equal(effectiveBuffer(s, 'INR', rates), 5000000); // same money, shown in rupees
  assert.equal(effectiveBuffer({ ...s, buffer: 0 }, 'INR', rates), 0);
  assert.equal(effectiveBuffer({ buffer: 'junk' }, 'INR', rates), 0);
});

test('switching display currency keeps the buffer economically the same', () => {
  const s = { buffer: 50000, bufferCurrency: 'GBP', rates };
  const inGbp = effectiveBuffer({ ...s, displayCurrency: 'GBP' }, 'GBP', rates);
  const inInr = effectiveBuffer({ ...s, displayCurrency: 'INR' }, 'INR', rates);
  assert.equal(inInr, inGbp * 100);
});

test('bufferMigration: legacy buffer gets the current display currency once', () => {
  assert.deepEqual(bufferMigration({ buffer: 5000, displayCurrency: 'INR' }), { bufferCurrency: 'INR' });
  assert.equal(bufferMigration({ buffer: 5000, bufferCurrency: 'GBP' }), null);
  assert.equal(bufferMigration({ buffer: 0, displayCurrency: 'INR' }), null);
  assert.equal(bufferMigration({}), null);
});

test('bufferFromForm: strict amount, empty or 0 clears it', () => {
  assert.deepEqual(bufferFromForm({ amountText: '1,250.50', currency: 'GBP' }), { buffer: 125050, bufferCurrency: 'GBP' });
  assert.deepEqual(bufferFromForm({ amountText: '', currency: 'INR' }), { buffer: 0, bufferCurrency: 'INR' });
  assert.deepEqual(bufferFromForm({ amountText: '0', currency: 'INR' }), { buffer: 0, bufferCurrency: 'INR' });
  assert.throws(() => bufferFromForm({ amountText: '12,50', currency: 'GBP' }), /point/);
  assert.throws(() => bufferFromForm({ amountText: 'abc', currency: 'GBP' }), /amount/);
  assert.throws(() => bufferFromForm({ amountText: '-5', currency: 'GBP' }), /amount/);
  assert.throws(() => bufferFromForm({ amountText: '5', currency: 'USD' }), /currency/);
});

test('parseRate: strict decimal, 0 < rate <= 1000', () => {
  assert.equal(parseRate('119.75'), 119.75);
  assert.equal(parseRate(' 105 '), 105);
  assert.equal(parseRate('0.5'), 0.5);
  assert.equal(parseRate(String(RATE_MAX)), RATE_MAX);
  for (const bad of ['', '0', '0.0', '-5', '1000.01', '1e3', 'abc', '1,000', '12,5', 'Infinity', 'NaN', '119.1234567', '.5']) {
    assert.throws(() => parseRate(bad), Error, bad);
  }
});

test('manualRates keeps the previous non-manual rates to return to', () => {
  const m = manualRates('119.75', rates, '2027-01-10');
  assert.deepEqual(m, { GBP_INR: 119.75, asOf: '2027-01-10', source: 'manual', stale: false, previous: rates });
  // Overriding an override keeps the original previous.
  const m2 = manualRates('120', m, '2027-01-11');
  assert.deepEqual(m2.previous, rates);
  assert.throws(() => manualRates('0', rates, '2027-01-10'));
});

test('clearManualRates returns the previous rates marked stale (refresh pending), else fallback', () => {
  const m = manualRates('119.75', rates, '2027-01-10');
  assert.deepEqual(clearManualRates(m), { ...rates, stale: true });
  assert.deepEqual(clearManualRates({ GBP_INR: 110, asOf: '2027-01-10', source: 'manual', stale: false }), { ...FALLBACK_RATES });
  assert.deepEqual(clearManualRates(rates), rates); // not manual: unchanged
  assert.deepEqual(clearManualRates(undefined), { ...FALLBACK_RATES });
});

test('rateStatus: live / stale / manual / placeholder', () => {
  assert.equal(rateStatus(rates).kind, 'live');
  assert.equal(rateStatus({ ...rates, stale: true }).kind, 'stale');
  assert.equal(rateStatus({ ...rates, source: 'manual' }).kind, 'manual');
  assert.equal(rateStatus(FALLBACK_RATES).kind, 'fallback');
  assert.equal(rateStatus(undefined).kind, 'fallback');
  for (const r of [rates, FALLBACK_RATES, { ...rates, source: 'manual' }]) assert.ok(rateStatus(r).label.length > 0);
});

test('backupSummary: counts records, rejects bad files with a message', () => {
  const good = JSON.stringify({
    version: 1, exportedAt: '2027-01-10T10:00:00.000Z',
    accounts: [{ id: 'a', name: 'A', type: 'current', currency: 'GBP', openingBalance: 0 }, { id: 'b', name: 'B', type: 'savings', currency: 'INR', openingBalance: 100 }],
    entries: [{ id: 'e', kind: 'spend', amount: 500, currency: 'GBP', accountId: 'a', date: '2027-01-05', categoryId: 'groceries' }],
    rules: [], goals: [{ id: 'g', name: 'G', targetAmount: 1000, currency: 'GBP', accountIds: ['b'] }], settings: [{ id: 'theme', value: 'dark' }],
  });
  assert.deepEqual(backupSummary(good), { accounts: 2, entries: 1, rules: 0, goals: 1, habits: 0, spaces: 0, boards: 0, tasks: 0, exportedAt: '2027-01-10T10:00:00.000Z' });
  assert.throws(() => backupSummary('not json'), /isn’t a MICKEY backup/);
  assert.throws(() => backupSummary(JSON.stringify({ version: 2 })), /isn’t a MICKEY backup/);
  assert.throws(() => backupSummary(JSON.stringify({ version: 1, accounts: [{}], entries: [], rules: [], goals: [], settings: [] })), /nothing was imported\. Account 1: missing id/);
  const bad = JSON.parse(good); bad.entries[0].amount = '5';
  assert.throws(() => backupSummary(JSON.stringify(bad)), /Entry 1: amount must be a whole number of pence above zero/);
});

test('hasRealData: true only for live records that are not demo', async () => {
  const { hasRealData } = await import('../js/settings-logic.js');
  const empty = { accounts: [], entries: [], rules: [], goals: [] };
  assert.equal(hasRealData(empty), false);
  assert.equal(hasRealData({ ...empty, accounts: [{ id: 'd', isDemo: true }] }), false);
  assert.equal(hasRealData({ ...empty, accounts: [{ id: 'x', deletedAt: 't' }] }), false);
  assert.equal(hasRealData({ ...empty, goals: [{ id: 'g' }] }), true);
  assert.equal(hasRealData({ ...empty, entries: [{ id: 'e', isDemo: false }] }), true);
  assert.equal(hasRealData({ ...empty, tasks: [{ id: 't' }] }), true);
  assert.equal(hasRealData({ ...empty, spaces: [{ id: 's' }] }), true);
  assert.equal(hasRealData({ ...empty, tasks: [{ id: 't', isDemo: true }] }), false);
  assert.equal(hasRealData(undefined), false);
});
