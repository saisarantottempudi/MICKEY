// Formatting and date helpers. All date math is UTC-based so it never depends on the machine timezone.
const LOCALES = { INR: 'en-IN', GBP: 'en-GB' };
const SYMBOLS = { INR: '₹', GBP: '£' };

// Integer part: plain digits, or commas used ONLY as thousands separators, western (1,234,567)
// or Indian (12,34,567). Anything else with a comma (e.g. "12,50") is rejected, never guessed.
const INT_PART = /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})$/;

/**
 * Parse user text like "1,234.50", "£12.50" or "₹1,00,000" into positive integer minor units.
 * A leading £ or ₹ and surrounding spaces are ignored. Throws Error('invalid amount').
 */
export function parseAmount(text) {
  const s = String(text ?? '').trim().replace(/^[£₹]\s*/, '');
  const m = s.match(/^([\d,]+)(?:\.(\d{1,2}))?$/);
  if (!m || !INT_PART.test(m[1])) throw new Error('invalid amount');
  const whole = m[1].replace(/,/g, '');
  const frac = m[2] ?? '';
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new Error('invalid amount');
  return minor;
}

const OTHER_SYMBOL = { INR: '£', GBP: '₹' };
/**
 * A leading £ on a rupee amount (or ₹ on a pound amount) is refused, never guessed: the message, or
 * null when the text is fine. `currency` is the field's currency ('INR' | 'GBP').
 */
export function symbolMismatch(text, currency) {
  const sym = OTHER_SYMBOL[currency];
  if (!sym || !String(text ?? '').trim().startsWith(sym)) return null;
  return `That looks like ${sym}… — switch the currency chip or remove the symbol`;
}

/** Preview parse: minor units, or null when invalid or carrying the other currency's symbol. */
export function amountOrNull(text, currency) {
  if (symbolMismatch(text, currency)) return null;
  try { return parseAmount(text); } catch { return null; }
}

/** Message for "12,50": a comma used as a decimal mark is rejected, never guessed. */
export const COMMA_DECIMAL_MESSAGE = 'Use a point for pence, e.g. 12.50';
// "12,50" / "£12,5": a comma that can only be a decimal mark (no point, 1-2 trailing digits).
export const looksCommaDecimal = (text) => /^[£₹]?\s*\d+(?:,\d{3})*,\d{1,2}$/.test(String(text ?? '').trim());

/**
 * Like parseAmount (same strict comma and symbol rules) but for balances: zero is allowed and an
 * empty string means 0. No minus sign is accepted. Throws Error('invalid amount').
 */
export function parseOpening(text) {
  const s = String(text ?? '').trim();
  if (!s) return 0;
  const bare = s.replace(/^[£₹]\s*/, '');
  if (/^0+(?:\.0{1,2})?$/.test(bare)) return 0;
  return parseAmount(s);
}

/** Minor units as plain input text, e.g. 4000 -> "40.00" (no symbol, no separators, no sign). */
export function amountText(minor) {
  if (!Number.isFinite(minor)) return '';
  const abs = Math.abs(Math.round(minor));
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

// One Intl.NumberFormat per locale: constructing them is the slow part of formatting.
const NUMBER_FORMATS = new Map();
function numberFormat(locale) {
  let f = NUMBER_FORMATS.get(locale);
  if (!f) {
    f = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    NUMBER_FORMATS.set(locale, f);
  }
  return f;
}

export function formatMoney(minor, currency) {
  const abs = Math.abs(minor);
  const num = numberFormat(LOCALES[currency] ?? 'en-GB').format(abs / 100);
  return `${minor < 0 ? '-' : ''}${SYMBOLS[currency] ?? currency + ' '}${num}`;
}

const parse = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return { y, m, d };
};
const pad = (n) => String(n).padStart(2, '0');
const fromUtc = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;

export function addDays(iso, n) {
  const { y, m, d } = parse(iso);
  return fromUtc(new Date(Date.UTC(y, m - 1, d + n)));
}

/** Add n months, clamping the day to the end of the target month. */
export function addMonths(iso, n) {
  const { y, m, d } = parse(iso);
  const total = y * 12 + (m - 1) + n;
  const ty = Math.floor(total / 12);
  const tm = total - ty * 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${pad(tm + 1)}-${pad(Math.min(d, last))}`;
}

/** Today's local calendar date as ISO. */
export function today() {
  const n = new Date();
  return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
}

/** True for a real calendar date written as YYYY-MM-DD. */
export function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
