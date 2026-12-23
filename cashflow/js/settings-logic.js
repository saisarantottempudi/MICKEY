// Pure Settings logic: safety buffer, manual exchange rate, backup checks. No DOM, no I/O.
import { convert, FALLBACK_RATES } from './fx.js';
import { parseOpening, looksCommaDecimal, COMMA_DECIMAL_MESSAGE, symbolMismatch } from './format.js';
import { CURRENCIES } from './models.js';
import { validateBackup, backupErrorMessage } from './backup-validate.js';

const fail = (m) => new Error(m);
const cur = (c, fallback = 'GBP') => (CURRENCIES.includes(c) ? c : fallback);

// ---------------------------------------------------------------- safety buffer
/**
 * The buffer as {amount, currency}. Stored as settings.buffer (minor units) + settings.bufferCurrency.
 * Before bufferCurrency existed the amount was in the display currency, so a missing currency means
 * the current display currency (bufferMigration() pins it at startup).
 */
export function bufferSetting(settings) {
  const s = settings ?? {};
  const amount = Number.isSafeInteger(s.buffer) && s.buffer > 0 ? s.buffer : 0;
  return { amount, currency: cur(s.bufferCurrency, cur(s.displayCurrency)) };
}

/** The buffer in `displayCurrency` minor units, converted at `rates`. */
export function effectiveBuffer(settings, displayCurrency, rates) {
  const b = bufferSetting(settings);
  if (!b.amount) return 0;
  return convert(b.amount, b.currency, cur(displayCurrency), rates ?? FALLBACK_RATES);
}

/** Settings patch that pins a legacy buffer's currency (the display currency now), or null. */
export function bufferMigration(settings) {
  const s = settings ?? {};
  if (CURRENCIES.includes(s.bufferCurrency) || !(Number.isSafeInteger(s.buffer) && s.buffer > 0)) return null;
  return { bufferCurrency: cur(s.displayCurrency) };
}

/** {amountText, currency} -> {buffer, bufferCurrency}. Empty or 0 clears it. */
export function bufferFromForm({ amountText, currency } = {}) {
  if (!CURRENCIES.includes(currency)) throw fail('Choose a currency');
  let buffer;
  const wrong = symbolMismatch(amountText, currency);
  if (wrong) throw fail(wrong);
  try { buffer = parseOpening(amountText); } catch {
    throw fail(looksCommaDecimal(amountText) ? COMMA_DECIMAL_MESSAGE : 'Enter an amount, like 500 or 1,250.50');
  }
  return { buffer, bufferCurrency: currency };
}

// ---------------------------------------------------------------- exchange rate
export const RATE_MAX = 1000;

/** "119.75" -> 119.75. Plain decimal only (up to 6 places), 0 < rate <= 1000. Throws Error(message). */
export function parseRate(text) {
  const s = String(text ?? '').trim();
  if (!/^\d{1,4}(?:\.\d{1,6})?$/.test(s)) throw fail('Enter the rupees per pound, like 119.75');
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) throw fail('The rate must be above zero');
  if (n > RATE_MAX) throw fail(`That rate looks wrong: enter ${RATE_MAX} or less`);
  return n;
}

/** A manual override. `previous` keeps the last non-manual rates so "Use live rate" can go back. */
export function manualRates(text, current, todayIso) {
  const GBP_INR = parseRate(text);
  const previous = current?.source === 'manual' ? current.previous : current;
  const out = { GBP_INR, asOf: todayIso, source: 'manual', stale: false };
  if (previous && previous.source !== 'manual') out.previous = previous;
  return out;
}

/**
 * Drop a manual override: the previous rates marked stale (a refresh should follow), or the
 * placeholder when there were none. Non-manual rates are returned unchanged.
 */
export function clearManualRates(rates) {
  if (!rates) return { ...FALLBACK_RATES };
  if (rates.source !== 'manual') return rates;
  const p = rates.previous;
  if (p && typeof p.GBP_INR === 'number' && Number.isFinite(p.GBP_INR) && p.GBP_INR > 0) return { ...p, stale: true };
  return { ...FALLBACK_RATES };
}

/** {kind: 'live'|'stale'|'manual'|'fallback', label} for the rate row. */
export function rateStatus(rates) {
  if (!rates || rates.source === 'fallback') return { kind: 'fallback', label: 'Placeholder' };
  if (rates.source === 'manual') return { kind: 'manual', label: 'Set by you' };
  if (rates.stale) return { kind: 'stale', label: 'May be out of date' };
  return { kind: 'live', label: 'Live' };
}

// ---------------------------------------------------------------- backup
/**
 * Checks a backup file's text before the import confirm sheet: {accounts, entries, rules, goals, exportedAt}.
 * Uses the same validator as store.importJson; throws an Error with the first few problems.
 */
export function backupSummary(text) {
  const v = validateBackup(text);
  if (!v.ok) throw fail(backupErrorMessage(v.errors));
  return { ...v.counts, exportedAt: typeof v.backup.exportedAt === 'string' ? v.backup.exportedAt : null };
}

/** True when this device holds any live record that isn't demo data (Load demo then asks first). */
export function hasRealData(state) {
  return ['accounts', 'entries', 'rules', 'goals'].some((k) => (state?.[k] ?? []).some((r) => r && !r.deletedAt && !r.isDemo));
}
