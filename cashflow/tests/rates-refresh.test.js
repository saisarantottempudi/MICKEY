import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshRates } from '../js/rates-refresh.js';
import { FALLBACK_RATES } from '../js/fx.js';

const CACHED = { GBP_INR: 110, asOf: '2026-12-01', source: 'api', stale: false };
const fakeStore = (rates) => {
  const writes = [];
  const store = { state: { settings: { rates } }, writes };
  store.setSetting = async (k, v) => { writes.push([k, v]); store.state.settings[k] = v; };
  return store;
};
const okFetch = (inr, delay = 0) => () => new Promise((resolve) => setTimeout(() => resolve({
  ok: true, json: async () => ({ date: '2026-12-22', rates: { INR: inr } }),
}), delay));

test('fast success is saved fresh', async () => {
  const s = fakeStore(CACHED);
  await refreshRates(s, { fetchFn: okFetch(118), timeoutMs: 50, today: '2026-12-22' });
  assert.deepEqual(s.state.settings.rates, { GBP_INR: 118, asOf: '2026-12-22', source: 'api', stale: false });
  assert.equal(s.writes.length, 1);
});

test('timeout marks cached stale, then the late success is saved', async () => {
  const s = fakeStore(CACHED);
  await refreshRates(s, { fetchFn: okFetch(119, 60), timeoutMs: 10, today: '2026-12-22' });
  assert.deepEqual(s.writes[0][1], { ...CACHED, stale: true });
  assert.deepEqual(s.state.settings.rates, { GBP_INR: 119, asOf: '2026-12-22', source: 'api', stale: false });
});

test('late success does not clobber a manual rate set meanwhile', async () => {
  const s = fakeStore(CACHED);
  const manual = { GBP_INR: 100, asOf: '2026-12-22', source: 'manual', stale: false };
  const p = refreshRates(s, { fetchFn: okFetch(119, 60), timeoutMs: 10, today: '2026-12-22' });
  await new Promise((r) => setTimeout(r, 30));
  s.state.settings.rates = manual;
  await p;
  assert.deepEqual(s.state.settings.rates, manual);
});

test('manual cached rate is never replaced or marked stale', async () => {
  const manual = { GBP_INR: 100, asOf: '2026-12-01', source: 'manual', stale: false };
  const s = fakeStore(manual);
  await refreshRates(s, { fetchFn: okFetch(119), timeoutMs: 50, today: '2026-12-22' });
  assert.equal(s.writes.length, 0);
});

test('network failure keeps cached rates marked stale; no cache falls back', async () => {
  const s = fakeStore(CACHED);
  await refreshRates(s, { fetchFn: () => Promise.reject(new Error('offline')), timeoutMs: 50, today: '2026-12-22' });
  assert.deepEqual(s.state.settings.rates, { ...CACHED, stale: true });
  const empty = fakeStore(undefined);
  await refreshRates(empty, { fetchFn: () => Promise.reject(new Error('offline')), timeoutMs: 50, today: '2026-12-22' });
  assert.deepEqual(empty.state.settings.rates, { ...FALLBACK_RATES });
});
