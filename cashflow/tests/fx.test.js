import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convert, fetchRates, FALLBACK_RATES } from '../js/fx.js';

const rates = { GBP_INR: 110, asOf: '2027-01-10', source: 'api', stale: false };
const okFetch = (body, ok = true, status = 200) => async () => ({ ok, status, json: async () => body });
const failFetch = async () => { throw new Error('offline'); };

test('convert GBP->INR and INR->GBP', () => {
  assert.equal(convert(10000, 'GBP', 'INR', rates), 1100000);
  assert.equal(convert(1100000, 'INR', 'GBP', rates), 10000);
});
test('convert same currency returns input', () => {
  assert.equal(convert(12345, 'INR', 'INR', rates), 12345);
  assert.equal(convert(-7, 'GBP', 'GBP', rates), -7);
});
test('convert rounds to nearest minor unit, symmetric for negatives', () => {
  assert.equal(convert(1, 'INR', 'GBP', rates), 0);
  assert.equal(convert(55, 'INR', 'GBP', rates), 1); // 0.5 -> away from zero
  assert.equal(convert(-55, 'INR', 'GBP', rates), -1);
  assert.equal(convert(-10000, 'GBP', 'INR', rates), -1100000);
});
test('convert never yields NaN with bad rates', () => {
  for (const bad of [undefined, null, {}, { GBP_INR: 0 }, { GBP_INR: NaN }, { GBP_INR: -3 }, { GBP_INR: Infinity }]) {
    const out = convert(10000, 'GBP', 'INR', bad);
    assert.ok(Number.isFinite(out));
    assert.equal(out, Math.round(10000 * FALLBACK_RATES.GBP_INR));
  }
});
test('convert rejects unsupported currencies', () => {
  assert.throws(() => convert(1, 'USD', 'INR', rates));
});
test('fetchRates success', async () => {
  let url;
  const f = async (u) => { url = u; return { ok: true, json: async () => ({ rates: { INR: 110.5 }, date: '2027-01-10' }) }; };
  assert.deepEqual(await fetchRates(f, undefined, '2027-01-10'), { GBP_INR: 110.5, source: 'api', stale: false, asOf: '2027-01-10' });
  assert.match(url, /^https:\/\/api\.frankfurter\.dev\/v1\/latest\?base=GBP&symbols=INR$/);
});
test('fetchRates failure with cache returns cached stale', async () => {
  const cached = { GBP_INR: 108, asOf: '2027-01-01', source: 'api', stale: false };
  assert.deepEqual(await fetchRates(failFetch, cached), { ...cached, stale: true });
});
test('fetchRates failure without cache returns fallback', async () => {
  const r = await fetchRates(failFetch);
  assert.deepEqual(r, FALLBACK_RATES);
  assert.equal(r.stale, true);
  assert.equal(r.source, 'fallback');
});
test('fetchRates treats non-2xx, bad JSON, bad rate as failure', async () => {
  assert.deepEqual(await fetchRates(okFetch({}, false, 500)), FALLBACK_RATES);
  const badJson = async () => ({ ok: true, json: async () => { throw new SyntaxError('bad'); } });
  assert.deepEqual(await fetchRates(badJson), FALLBACK_RATES);
  for (const INR of [0, -1, NaN, 'x', null]) {
    assert.deepEqual(await fetchRates(okFetch({ rates: { INR }, date: '2027-01-10' })), FALLBACK_RATES);
  }
  assert.deepEqual(await fetchRates(okFetch(null)), FALLBACK_RATES);
});
test('fetchRates uses today-ish asOf fallback when date missing', async () => {
  const r = await fetchRates(okFetch({ rates: { INR: 100 } }));
  assert.equal(r.source, 'api');
  assert.match(r.asOf, /^\d{4}-\d{2}-\d{2}$/);
});
test('manual override is returned as-is without fetching', async () => {
  const manual = { GBP_INR: 99, asOf: '2027-02-01', source: 'manual', stale: false };
  let called = false;
  const r = await fetchRates(async () => { called = true; return okFetch({ rates: { INR: 120 } })(); }, manual);
  assert.equal(called, false);
  assert.deepEqual(r, manual);
});
test('no fetch available falls back without throwing', async () => {
  assert.deepEqual(await fetchRates(null), FALLBACK_RATES);
});

test('FALLBACK_RATES: labelled placeholder near the current market (119), always stale', () => {
  assert.equal(FALLBACK_RATES.GBP_INR, 119);
  assert.equal(FALLBACK_RATES.source, 'fallback');
  assert.equal(FALLBACK_RATES.stale, true);
});

// Final review should-fix (5): the service worker can answer from its stale-while-revalidate cache
// while offline; the body's own date decides staleness.
test('fetchRates: a cached body older than 3 days is marked stale; 3 days or newer is live', async () => {
  const resp = (date) => async () => ({ ok: true, json: async () => ({ date, rates: { INR: 118.5 } }) });
  const old = await fetchRates(resp('2027-01-10'), undefined, '2027-01-15');
  assert.deepEqual(old, { GBP_INR: 118.5, asOf: '2027-01-10', source: 'api', stale: true });
  const weekend = await fetchRates(resp('2027-01-12'), undefined, '2027-01-15');
  assert.equal(weekend.stale, false);
  const fresh = await fetchRates(resp('2027-01-15'), undefined, '2027-01-15');
  assert.equal(fresh.stale, false);
  const noDate = await fetchRates(async () => ({ ok: true, json: async () => ({ rates: { INR: 118.5 } }) }), undefined, '2027-01-15');
  assert.equal(noDate.stale, false);
  assert.equal(noDate.asOf, '2027-01-15');
});
