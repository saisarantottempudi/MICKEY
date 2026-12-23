// Final review C1 (eviction protection + backup reminder) and I5 (export on iOS standalone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  backupNudge, BACKUP_MAX_AGE_DAYS, SNOOZE_DAYS, snoozeUntil, exportMethod, exportFileName,
  requestPersist, storageStatus, DEVICE_KEYS, readDeviceLocal, writeDeviceLocal,
} from '../js/backup.js';

const DAY = 86400000;
const NOW = Date.parse('2027-01-15T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const nudge = (o = {}) => backupNudge({ now: NOW, lastExportAt: null, hasRealData: true, syncActive: false, snoozedUntil: null, ...o });

test('backupNudge: nothing without real data, or while sync is active', () => {
  assert.equal(nudge({ hasRealData: false }), null);
  assert.equal(nudge({ syncActive: true }), null);
  assert.equal(nudge({ hasRealData: false, lastExportAt: iso(NOW - 400 * DAY) }), null);
  assert.equal(nudge({ syncActive: true, lastExportAt: iso(NOW - 400 * DAY) }), null);
});

test('backupNudge: never exported with real data -> info nudge', () => {
  const n = nudge();
  assert.equal(n.severity, 'info');
  assert.match(n.message, /haven.t backed up/i);
  assert.equal(nudge({ lastExportAt: 'garbage' }).severity, 'info'); // unreadable = never
});

test('backupNudge: recent export -> null; exactly 30 days -> null; older -> warning with day count', () => {
  assert.equal(BACKUP_MAX_AGE_DAYS, 30);
  assert.equal(nudge({ lastExportAt: iso(NOW - 2 * DAY) }), null);
  assert.equal(nudge({ lastExportAt: iso(NOW - 30 * DAY) }), null);
  const n = nudge({ lastExportAt: iso(NOW - 31 * DAY) });
  assert.equal(n.severity, 'warning');
  assert.match(n.message, /31 days/);
  // a timestamp more than a day in the future (clock was wrong) is unreadable: treated as never
  assert.equal(nudge({ lastExportAt: iso(NOW + 5 * DAY) }).severity, 'info');
  assert.equal(nudge({ lastExportAt: iso(NOW + DAY / 2) }), null); // small clock skew is fine
});

test('backupNudge: snoozed hides it until the snooze ends', () => {
  assert.equal(SNOOZE_DAYS, 7);
  assert.equal(nudge({ snoozedUntil: iso(NOW + DAY) }), null);
  assert.equal(nudge({ snoozedUntil: iso(NOW - 1) }).severity, 'info');
  assert.equal(nudge({ snoozedUntil: 'nonsense' }).severity, 'info');
  // a snooze further ahead than a fresh 7-day snooze plus a day can't be real: ignored
  assert.equal(nudge({ snoozedUntil: iso(NOW + 7 * DAY) }), null);
  assert.equal(nudge({ snoozedUntil: iso(NOW + 9 * DAY) }).severity, 'info');
  assert.equal(snoozeUntil(NOW), iso(NOW + 7 * DAY));
});

test('exportMethod: share when files can be shared, else download', () => {
  const file = { name: 'x.json' };
  assert.equal(exportMethod({ share: () => {}, canShare: () => true }, file), 'share');
  assert.equal(exportMethod({ share: () => {}, canShare: () => false }, file), 'download');
  assert.equal(exportMethod({ share: () => {} }, file), 'download'); // no canShare: can't know files work
  assert.equal(exportMethod({ canShare: () => true }, file), 'download');
  assert.equal(exportMethod({ share: () => {}, canShare: () => { throw new Error('x'); } }, file), 'download');
  assert.equal(exportMethod(undefined, file), 'download');
  assert.equal(exportMethod({}, null), 'download');
});

test('exportFileName is dated and safe', () => {
  assert.equal(exportFileName('2027-01-15'), 'cashflow-export-2027-01-15.json');
});

test('requestPersist: feature-detected, never throws, stores the result device-locally', async () => {
  const store = new Map();
  const ls = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  assert.equal(await requestPersist({ nav: {}, ls }), null);
  assert.equal(store.has(DEVICE_KEYS.persisted), false);
  assert.equal(await requestPersist({ nav: { storage: { persisted: async () => true, persist: async () => { throw new Error('no'); } } }, ls }), true);
  assert.equal(store.get(DEVICE_KEYS.persisted), 'true');
  assert.equal(await requestPersist({ nav: { storage: { persisted: async () => false, persist: async () => false } }, ls }), false);
  assert.equal(store.get(DEVICE_KEYS.persisted), 'false');
  assert.equal(await requestPersist({ nav: { storage: { persist: async () => { throw new Error('x'); } } }, ls }), null);
  assert.equal(await requestPersist({ nav: { storage: { persist: async () => true } }, ls: { setItem: () => { throw new Error('blocked'); } } }), true);
});

test('storageStatus copy', () => {
  assert.deepEqual(storageStatus('true'), { protected: true, text: 'Storage protected' });
  const no = storageStatus('false');
  assert.equal(no.protected, false);
  assert.equal(no.text, 'Browser may clear this data if unused — install to Home Screen or turn on sync');
  assert.equal(storageStatus(null).protected, false);
});

test('device-local helpers survive a blocked localStorage', () => {
  const bad = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
  assert.equal(readDeviceLocal(DEVICE_KEYS.lastExportAt, bad), null);
  assert.equal(writeDeviceLocal(DEVICE_KEYS.lastExportAt, 'v', bad), false);
  assert.deepEqual(Object.values(DEVICE_KEYS).sort(), ['cashflow.backupSnoozedUntil', 'cashflow.lastExportAt', 'cashflow.persisted']);
});
