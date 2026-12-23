// FX conversion (INR/GBP) and rate fetching. Never produces NaN: bad/missing rates use FALLBACK_RATES.
// Rates = { GBP_INR: number, asOf: 'YYYY-MM-DD', source: 'api'|'manual'|'fallback', stale: boolean }

// PLACEHOLDER (about the late-2026 level): not a live market rate. Used only when no live or cached rate exists; always stale.
export const FALLBACK_RATES = Object.freeze({
  GBP_INR: 119,
  asOf: '1970-01-01',
  source: 'fallback',
  stale: true,
});

// Hostname must stay in the sw.js RATES_HOSTS allowlist.
const RATES_URL = 'https://api.frankfurter.dev/v1/latest?base=GBP&symbols=INR';

const validRate = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

// Round to nearest minor unit, half away from zero (symmetric, as liability balances are negative).
const roundMinor = (x) => Math.sign(x) * Math.round(Math.abs(x));

export function convert(minor, from, to, rates) {
  if (from === to) return minor;
  const rate = validRate(rates?.GBP_INR) ? rates.GBP_INR : FALLBACK_RATES.GBP_INR;
  if (from === 'GBP' && to === 'INR') return roundMinor(minor * rate);
  if (from === 'INR' && to === 'GBP') return roundMinor(minor / rate);
  throw new Error(`unsupported currency pair ${from}->${to}`);
}

/**
 * Resolve current rates. Never throws.
 * - A `cached` Rates with source 'manual' is a user override: returned as-is, fetch is NOT called,
 *   and it is never replaced unless the caller clears it.
 * - On success: { GBP_INR, asOf, source: 'api', stale: false }.
 * - On any failure (no fetch, network error, non-2xx, bad JSON, bad rate): the cached rates marked
 *   stale: true, or FALLBACK_RATES when there is no usable cache.
 */
const STALE_AFTER_DAYS = 3;
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const daysOld = (asOf, todayIso) => (Date.parse(`${todayIso}T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86400000;

/**
 * Fetch live rates. The service worker may answer from its stale-while-revalidate cache (offline), so
 * the body's own date decides freshness: a rate more than 3 days older than todayIso is marked stale.
 */
export async function fetchRates(fetchFn = globalThis.fetch, cached, todayIso = localToday()) {
  if (cached?.source === 'manual') return cached;
  try {
    if (typeof fetchFn !== 'function') throw new Error('no fetch available');
    const res = await fetchFn(RATES_URL);
    if (!res?.ok) throw new Error(`rates http ${res?.status}`);
    const body = await res.json();
    const inr = body?.rates?.INR;
    if (!validRate(inr)) throw new Error('invalid INR rate');
    const dated = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date);
    const asOf = dated ? body.date : todayIso;
    return { GBP_INR: inr, asOf, source: 'api', stale: daysOld(asOf, todayIso) > STALE_AFTER_DAYS };
  } catch {
    if (cached && validRate(cached.GBP_INR)) return { ...cached, stale: true };
    return { ...FALLBACK_RATES };
  }
}
