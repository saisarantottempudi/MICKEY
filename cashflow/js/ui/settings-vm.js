// Settings view-model pieces. Pure: no DOM, no I/O. Recurring rules are listed here; they are never
// materialised as entries (the forecast projects them).
import { expandRecurring } from '../recurring.js';
import { addDays, formatMoney, parseAmount, symbolMismatch } from '../format.js';
import { categoryLabel } from '../categories.js';
import { isIsoDate, looksCommaDecimal, COMMA_DECIMAL_MESSAGE } from './entry-form.js';

const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const fail = (message, field) => Object.assign(new Error(message), { field });
const LOOKAHEAD_DAYS = 400; // covers a yearly rule
const fmt = (iso, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T00:00:00Z`));
const ordinal = (n) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${s}`;
};

/** First line of the "Erase all data?" sheet. what: "2 accounts, 5 entries ..." */
export const eraseIntro = (what, hasPin) => `This permanently deletes ${what}${hasPin ? ', your settings and the app PIN' : ' and your settings'} from this device. There is no undo.`;

export function cadenceText(rule) {
  if (rule.frequency === 'weekly') return `Weekly on ${fmt(rule.startDate, { weekday: 'long' })}s`;
  if (rule.frequency === 'yearly') return `Yearly on ${fmt(rule.startDate, { day: 'numeric', month: 'short' })}`;
  return `Monthly on the ${ordinal(rule.dayOfMonth ?? Number(rule.startDate.slice(8, 10)))}`;
}

/**
 * Live rules as rows: {id, kind, title, amountText, cadence, nextDate (null when ended), ended,
 * endDate, accountName, currency, amount}. Sorted by next date (ended last), then title.
 */
export function rulesViewModel(state, todayIso) {
  const settings = state?.settings ?? {};
  const names = new Map(live(state?.accounts).map((a) => [a.id, a.name]));
  const horizon = addDays(todayIso, LOOKAHEAD_DAYS);
  return live(state?.rules).map((r) => {
    const next = expandRecurring([r], todayIso, horizon)[0]?.date ?? null;
    const title = r.note?.trim() || (r.kind === 'transfer' ? 'Transfer' : categoryLabel(settings, r.kind, r.categoryId));
    const sign = r.kind === 'spend' ? '−' : r.kind === 'income' ? '+' : '';
    return {
      id: r.id, kind: r.kind, title, amount: r.amount, currency: r.currency,
      amountText: `${sign}${formatMoney(r.amount, r.currency)}`,
      cadence: cadenceText(r), nextDate: next, ended: next === null, endDate: r.endDate ?? null,
      accountName: names.get(r.accountId) ?? 'Deleted account',
      toAccountName: r.toAccountId ? names.get(r.toAccountId) ?? 'Deleted account' : null,
    };
  }).sort((a, b) => (a.ended - b.ended)
    || String(a.nextDate ?? '').localeCompare(String(b.nextDate ?? ''))
    || a.title.localeCompare(b.title));
}

/**
 * Minimal rule edit: {amountText, endDate ('' = none)} -> patch {amount, endDate, toAmount?}.
 * A cross-currency transfer rule keeps its recorded rate, so toAmount follows the new amount.
 */
export function rulePatchFromForm(form, rule) {
  let amount;
  const wrong = symbolMismatch(form?.amountText, rule?.currency);
  if (wrong) throw fail(wrong, 'amount');
  try { amount = parseAmount(form?.amountText); } catch {
    throw fail(looksCommaDecimal(form?.amountText) ? COMMA_DECIMAL_MESSAGE : 'Enter an amount above zero', 'amount');
  }
  const end = String(form.endDate ?? '').trim();
  if (end && (!isIsoDate(end) || end <= rule.startDate)) throw fail('End date must be after the start date', 'endDate');
  const patch = { amount, endDate: end || undefined };
  if (rule.toAmount != null && Number.isFinite(rule.rate) && rule.rate > 0) patch.toAmount = Math.round(amount * rule.rate);
  return patch;
}
