// Pure form logic for the Add and Can-I-afford sheets. No DOM, no I/O, never mutates its inputs.
// Validation errors are Error objects with a user-readable `message` and a `field` naming the input
// to mark invalid: 'kind' | 'amount' | 'account' | 'toAccount' | 'toAmount' | 'date' | 'endDate' | 'repeat'.
import { parseAmount, formatMoney, addDays, looksCommaDecimal, COMMA_DECIMAL_MESSAGE, isIsoDate, symbolMismatch } from '../format.js';
import { effectiveBuffer } from '../settings-logic.js';
import { CURRENCIES, isShared } from '../models.js';
import { categoriesFor } from '../categories.js';
import { canAfford } from '../forecast.js';
import { convert, FALLBACK_RATES } from '../fx.js';

export const KINDS = ['spend', 'income', 'transfer'];
export const REPEATS = ['never', 'weekly', 'monthly', 'yearly'];
export const AFFORD_DAYS = 90;
export const AFFORD_MAX_DAYS = 365;
const AMOUNT_MESSAGE = 'Enter an amount above zero';

const fail = (message, field) => Object.assign(new Error(message), { field });
const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);

export { looksCommaDecimal, COMMA_DECIMAL_MESSAGE, isIsoDate }; // live in format.js; re-exported for existing callers

function amountOf(text, message, field, currency) {
  const wrong = symbolMismatch(text, currency);
  if (wrong) throw fail(wrong, field);
  try { return parseAmount(text); } catch {
    throw fail(looksCommaDecimal(text) ? COMMA_DECIMAL_MESSAGE : message, field);
  }
}

/**
 * What to show under an amount field while typing: {text, ok}.
 * Valid -> the formatted amount in `currency`; empty -> ''; otherwise the validation hint.
 */
export function amountEcho(text, currency) {
  if (!String(text ?? '').trim()) return { text: '', ok: false };
  try { return { text: formatMoney(amountOf(text, AMOUNT_MESSAGE, 'amount', currency), currency), ok: true }; } catch (e) {
    return { text: e.message, ok: false };
  }
}

/**
 * Form -> Entry fields (no id/updatedAt: the store assigns them).
 * form: {kind, amountText, accountId, toAccountId?, toAmountText?, categoryId?, date, note?}
 * settings (optional): state.settings, so custom and hidden categories are accepted (built-ins only
 * without it). An unknown category id becomes 'other'.
 * Cross-currency transfers store toAmount (destination minor units) and
 * rate = toAmount / amount, i.e. destination minor units per source minor unit.
 * Fields are checked in the order they appear in the sheet.
 */
export function entryFromForm(form, accounts, settings) {
  const kind = form?.kind;
  if (!KINDS.includes(kind)) throw fail('Choose spend, income or transfer', 'kind');
  const byId = new Map(live(accounts).map((a) => [a.id, a]));
  const src0 = byId.get(form.accountId);
  const amount = amountOf(form.amountText, AMOUNT_MESSAGE, 'amount', src0?.currency);
  const src = src0;
  if (!src) throw fail('Choose an account', 'account');
  // A shared (split) account can pay for spending (your share when someone else paid) and take part in
  // transfers (split bills, settling up), but money paid back to you is a transfer, not income.
  if (kind === 'income' && isShared(src)) throw fail('Money a flatmate pays you back is a transfer from the shared account', 'account');

  const entry = { kind, date: null, accountId: src.id };
  let dst = null;
  if (kind === 'transfer') {
    if (form.toAccountId && form.toAccountId === src.id) throw fail('Choose two different accounts', 'toAccount');
    dst = byId.get(form.toAccountId);
    if (!dst) throw fail('Choose a destination account', 'toAccount');
    entry.toAccountId = dst.id;
  }
  entry.amount = amount;
  entry.currency = src.currency;
  if (dst && dst.currency !== src.currency) {
    entry.toAmount = amountOf(form.toAmountText, 'Enter the amount received', 'toAmount', dst.currency);
    entry.rate = entry.toAmount / amount;
  }
  if (kind !== 'transfer') {
    const list = categoriesFor(settings ?? {}, kind, { includeHidden: true });
    entry.categoryId = list.some((c) => c.id === form.categoryId) ? form.categoryId : 'other';
  }
  if (!isIsoDate(form.date)) throw fail('Enter a valid date', 'date');
  entry.date = form.date;
  const note = typeof form.note === 'string' ? form.note.trim() : '';
  if (note) entry.note = note;
  return entry;
}

/**
 * Form with repeat 'weekly'|'monthly'|'yearly' (and optional endDate) -> Rule fields.
 * Starts on the chosen date; monthly rules repeat on that day of the month. Nothing is backfilled:
 * future occurrences are projected by the forecast.
 */
export function ruleFromForm(form, accounts, settings) {
  const e = entryFromForm(form, accounts, settings);
  const frequency = form.repeat;
  if (!REPEATS.includes(frequency) || frequency === 'never') throw fail('Choose how often it repeats', 'repeat');
  const rule = { kind: e.kind, accountId: e.accountId };
  if (e.toAccountId) rule.toAccountId = e.toAccountId;
  rule.amount = e.amount;
  rule.currency = e.currency;
  if (e.toAmount != null) { rule.toAmount = e.toAmount; rule.rate = e.rate; }
  if (e.categoryId) rule.categoryId = e.categoryId;
  if (e.note) rule.note = e.note;
  rule.frequency = frequency;
  if (frequency === 'monthly') rule.dayOfMonth = Number(e.date.slice(8, 10));
  rule.startDate = e.date;
  const end = typeof form.endDate === 'string' ? form.endDate.trim() : '';
  if (end) {
    if (!isIsoDate(end) || end <= e.date) throw fail('End date must be after the start date', 'endDate');
    rule.endDate = end;
  }
  return rule;
}

/**
 * "Can I afford it?" from {amountText, currency, date} and store state, over AFFORD_DAYS days.
 * The date must be today .. today + AFFORD_MAX_DAYS ('Pick a date within the next year').
 * Returns amounts in display-currency minor units:
 * {affordable, breachesBuffer, shortfall, lowest: {date, balance}, purchaseAmount, currency, buffer, verdict}
 * verdict: 'yes' | 'tight' (affordable but below the buffer) | 'no'.
 */
export function affordFromForm(form, state, todayIso) {
  const settings = state?.settings ?? {};
  const currency = settings.displayCurrency === 'INR' ? 'INR' : 'GBP';
  const amount = amountOf(form?.amountText, AMOUNT_MESSAGE, 'amount', CURRENCIES.includes(form?.currency) ? form.currency : currency);
  if (!isIsoDate(form.date)) throw fail('Enter a valid date', 'date');
  if (form.date < todayIso || form.date > addDays(todayIso, AFFORD_MAX_DAYS)) throw fail('Pick a date within the next year', 'date');
  const from = CURRENCIES.includes(form.currency) ? form.currency : currency;
  const rates = settings.rates ?? FALLBACK_RATES;
  const buffer = effectiveBuffer(settings, currency, rates);
  const input = {
    accounts: live(state.accounts), entries: live(state.entries), rules: live(state.rules),
    rates, currency, buffer, today: todayIso, days: AFFORD_DAYS,
  };
  const r = canAfford(input, { amount, currency: from, date: form.date });
  return {
    affordable: r.affordable,
    breachesBuffer: r.breachesBuffer,
    shortfall: r.shortfall,
    lowest: { ...r.lowest },
    purchaseAmount: convert(amount, from, currency, rates),
    currency,
    buffer,
    verdict: !r.affordable ? 'no' : r.breachesBuffer ? 'tight' : 'yes',
  };
}

/** Categories reordered by how often live entries of `kind` use them (most first); ties keep list order. */
export function rankCategories(list, entries, kind) {
  const counts = new Map();
  for (const e of live(entries)) if (e.kind === kind && e.categoryId) counts.set(e.categoryId, (counts.get(e.categoryId) ?? 0) + 1);
  return list.map((c, i) => ({ c, i, n: counts.get(c.id) ?? 0 }))
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.c);
}

// Where money is usually spent from, best first. Deposits are locked; cards/pay-later, then shared, come last.
const SPEND_ORDER = ['current', 'cash', 'savings', 'pot'];
const LATE_ORDER = ['deposit', 'credit_card', 'pay_later', 'shared'];
/**
 * The Add sheet's starting account: the last one used on this device if it's still offered (and not a
 * shared account, unless it's the only one), else the
 * first spendable account (real accounts before demo ones, current before cash before savings...).
 */
export function defaultAccountId(accounts, lastId) {
  if (!accounts?.length) return null;
  // A shared account is never the starting point, even if last used (a settle-up or someone else's bill).
  if (lastId && accounts.some((a) => a.id === lastId && (!isShared(a) || accounts.length === 1))) return lastId;
  const rank = (a) => (SPEND_ORDER.includes(a.type)
    ? SPEND_ORDER.indexOf(a.type) + (a.isDemo ? 10 : 0) // real spendable, then demo spendable
    : 50 + Math.max(0, LATE_ORDER.indexOf(a.type)) + (a.isDemo ? 10 : 0));
  return [...accounts].sort((x, y) => rank(x) - rank(y))[0].id; // stable: keeps the caller's name order
}
