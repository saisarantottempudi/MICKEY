// Goals view-model and goal form logic. Pure: no DOM, no I/O. Goal money is in the goal's own
// currency (goalProgress converts linked account balances into it).
import { goalProgress } from '../goals.js';
import { FALLBACK_RATES } from '../fx.js';
import { formatMoney, parseAmount, symbolMismatch } from '../format.js';
import { CURRENCIES, isLiability, isShared } from '../models.js';
import { isIsoDate, looksCommaDecimal, COMMA_DECIMAL_MESSAGE } from './entry-form.js';

export const GOAL_NAME_MAX = 40;
const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const fail = (message, field) => Object.assign(new Error(message), { field });
const monthYear = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'short', year: 'numeric' })
  .format(new Date(`${iso}T00:00:00Z`));

/** Whole months from a to b (ISO), at least 1. */
export function monthsUntil(a, b) {
  const [y, m, d] = a.split('-').map(Number);
  const [ty, tm, td] = b.split('-').map(Number);
  let months = (ty * 12 + tm) - (y * 12 + m);
  if (td < d) months -= 1;
  return Math.max(1, months);
}

/**
 * Accounts that can hold savings: live, not a card, pay-later or shared (split) account. Sorted by name.
 * Hidden accounts are left out (pickers), except ids in `keep` (already chosen when editing); pass
 * keep = true to include every hidden one (validation).
 */
export const eligibleAccounts = (accounts, keep = []) => live(accounts)
  .filter((a) => !isLiability(a) && !isShared(a) && (!a.hidden || keep === true || keep.includes(a.id)))
  .sort((x, y) => String(x.name).localeCompare(String(y.name)));

const TONES = { reached: 'positive', 'on-track': 'positive', behind: 'warning', overdue: 'warning', 'no-deadline': 'muted', 'not-started': 'muted' };

/**
 * Status of one goal from its goalProgress: {status, tone, statusText, monthlyNeeded, monthsLeft}.
 * Shared by the Goals screen and Home's goal card so both say the same thing.
 * monthlyNeeded is null when there is no deadline or it has passed (no per-month figure applies).
 */
export function goalStatus(goal, p, todayIso) {
  const s = statusOf(goal, p, todayIso);
  return { ...s, tone: TONES[s.status] };
}

function statusOf(goal, p, todayIso) {
  const target = goal.targetAmount;
  const remaining = Math.max(0, target - p.saved);
  const fmt = (n) => formatMoney(n, goal.currency);
  if (target > 0 && remaining === 0) return { status: 'reached', monthlyNeeded: 0, monthsLeft: 0, statusText: 'Target reached' };
  if (!goal.targetDate) {
    if (p.projectedDate) return { status: 'no-deadline', monthlyNeeded: null, monthsLeft: null, statusText: `At this pace, reached ${monthYear(p.projectedDate)}` };
    return {
      status: 'not-started', monthlyNeeded: null, monthsLeft: null,
      statusText: (goal.accountIds ?? []).length ? 'Add money to its accounts to see when you’ll get there' : 'Link an account to start tracking',
    };
  }
  if (goal.targetDate < todayIso) {
    return { status: 'overdue', monthlyNeeded: null, monthsLeft: 0, statusText: `Deadline passed, ${fmt(remaining)} to go` };
  }
  const monthsLeft = monthsUntil(todayIso, goal.targetDate);
  const monthlyNeeded = Math.ceil(remaining / monthsLeft);
  if (p.onTrack) {
    return { status: 'on-track', monthlyNeeded, monthsLeft, statusText: `On track for ${monthYear(p.projectedDate)}` };
  }
  return {
    status: 'behind', monthlyNeeded, monthsLeft,
    statusText: `Behind: save ${fmt(monthlyNeeded)} a month to reach it by ${monthYear(goal.targetDate)}`,
  };
}

/** {currency, goals: [...], eligibleAccounts, isEmpty}. Goals sorted by deadline (none last), then name. */
export function goalsViewModel(state, todayIso) {
  const settings = state?.settings ?? {};
  const rates = settings.rates ?? FALLBACK_RATES;
  const accounts = live(state?.accounts);
  const entries = live(state?.entries);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const goals = live(state?.goals)
    .sort((a, b) => (a.targetDate ? 0 : 1) - (b.targetDate ? 0 : 1)
      || String(a.targetDate ?? '').localeCompare(String(b.targetDate ?? ''))
      || String(a.name).localeCompare(String(b.name)))
    .map((g) => {
      const p = goalProgress(g, accounts, entries, rates, todayIso);
      return {
        id: g.id, name: g.name, currency: g.currency, targetAmount: g.targetAmount, targetDate: g.targetDate ?? null,
        accountIds: [...(g.accountIds ?? [])],
        accountNames: (g.accountIds ?? []).map((id) => byId.get(id)?.name).filter(Boolean),
        saved: p.saved, pct: p.pct, monthlyRate: p.monthlyRate, projectedDate: p.projectedDate, onTrack: p.onTrack,
        remaining: Math.max(0, g.targetAmount - p.saved),
        ...goalStatus(g, p, todayIso),
      };
    });
  return {
    currency: settings.displayCurrency === 'INR' ? 'INR' : 'GBP',
    goals,
    eligibleAccounts: eligibleAccounts(accounts).map((a) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type })),
    isEmpty: goals.length === 0,
  };
}

/**
 * {name, amountText, currency, targetDate ('' = none), accountIds, keepDate?} -> goal fields.
 * targetDate is always present (undefined when none) so an edit clears a removed deadline.
 * keepDate: the goal's current deadline when editing; it may stay even if it's now in the past.
 * Errors carry `field`: 'name' | 'amount' | 'currency' | 'date' | 'accounts'.
 */
export function goalFromForm(form, accounts, todayIso) {
  const name = String(form?.name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw fail('Give the goal a name', 'name');
  if (name.length > GOAL_NAME_MAX) throw fail(`Use ${GOAL_NAME_MAX} characters or fewer`, 'name');
  let targetAmount;
  const wrong = symbolMismatch(form.amountText, form.currency);
  if (wrong) throw fail(wrong, 'amount');
  try { targetAmount = parseAmount(form.amountText); } catch {
    throw fail(looksCommaDecimal(form.amountText) ? COMMA_DECIMAL_MESSAGE : 'Enter a target above zero', 'amount');
  }
  if (!CURRENCIES.includes(form.currency)) throw fail('Choose pounds or rupees', 'currency');
  const date = String(form.targetDate ?? '').trim();
  if (date) {
    if (!isIsoDate(date)) throw fail('Enter a valid date', 'date');
    if (date < todayIso && date !== form.keepDate) throw fail('Pick a deadline from today on', 'date');
  }
  const ok = new Set(eligibleAccounts(accounts, true).map((a) => a.id));
  const accountIds = [...new Set(form.accountIds ?? [])].filter((id) => ok.has(id));
  if (!accountIds.length) throw fail('Choose at least one account that holds this money', 'accounts');
  return { name, targetAmount, currency: form.currency, targetDate: date || undefined, accountIds };
}
