// Background exchange-rate refresh for app start. Never throws, never blocks first paint.
import { fetchRates, FALLBACK_RATES } from './fx.js';

export const RATES_TIMEOUT_MS = 5000;
const TIMED_OUT = Symbol('timeout');

async function save(store, rates) {
  if (JSON.stringify(rates) !== JSON.stringify(store.state.settings.rates)) await store.setSetting('rates', rates);
}

/**
 * Race fetchRates against a timeout. If the timeout wins, the cached rates are saved marked stale
 * (a manual override is left alone), but the fetch keeps going: a late successful 'api' result is
 * still saved, unless the user has set a manual rate in the meantime.
 * Resolves when everything (including a late result) has settled.
 */
export async function refreshRates(store, { fetchFn = globalThis.fetch?.bind(globalThis), timeoutMs = RATES_TIMEOUT_MS, today } = {}) {
  const cached = store.state.settings.rates ?? FALLBACK_RATES;
  const fetching = fetchRates(fetchFn, cached, today);
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs); });
  try {
    const first = await Promise.race([fetching, timeout]);
    clearTimeout(timer);
    if (first !== TIMED_OUT) { await save(store, first); return; }
    if (cached.source !== 'manual') await save(store, { ...cached, stale: true });
    const late = await fetching;
    if (late.source === 'api' && store.state.settings.rates?.source !== 'manual') await save(store, late);
  } catch (e) {
    console.warn('rates refresh failed; keeping cached rates', e);
  }
}
