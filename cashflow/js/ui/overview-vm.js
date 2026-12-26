// The overview's extra figures: daily allowance, what is coming up, this month's spending and the latest
// entries. Pure: no DOM, no I/O.
import { expandRecurring } from '../recurring.js';
import { addDays } from '../format.js';
import { convert, FALLBACK_RATES } from '../fx.js';
import { daysBetween } from './home-vm.js';
import { insightsViewModel } from './insights-vm.js';
import { transactionsViewModel } from './txn-vm.js';

const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const NO_PAY_DAYS = 30;

/** Safe to spend, shared out over the days until the next repeating income (else 30). Rounded down. */
export function dailyAllowance(safeToSpend, rules, today) {
  const pay = expandRecurring(live(rules).filter((r) => r.kind === 'income'), addDays(today, 1), addDays(today, 62))[0]?.date ?? null;
  const days = pay ? daysBetween(today, pay) : NO_PAY_DAYS;
  return { amount: Math.max(0, Math.floor(safeToSpend / days)), days, payday: pay };
}

/** Owed balances and repeating bills in the next 30 days, soonest first. Only owed ones have a Pay button. */
export function upcomingBills(owed, rules, today, currency, rates, accountNames = {}) {
  const repeating = expandRecurring(live(rules).filter((r) => r.kind === 'spend'), today, addDays(today, NO_PAY_DAYS))
    .map((e) => ({ key: e.id, name: e.note || 'Repeating bill', date: e.date, amount: convert(e.amount, e.currency, currency, rates), payAccountId: null }));
  // Pay records the next payment of an account, so only its soonest row gets the button.
  const due = owed.map((o, i) => ({
    key: `${o.accountId}@${o.dueDate}`, name: o.accountName, date: o.dueDate, amount: o.amount,
    payAccountId: owed.findIndex((x) => x.accountId === o.accountId) === i ? o.accountId : null,
    ...(o.payFromId ? { fromName: accountNames[o.payFromId] } : {}),
  }));
  return [...due, ...repeating]
    .map((b) => ({ ...b, days: daysBetween(today, b.date) }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 6);
}

export function overviewViewModel(state, home, today) {
  const rates = state.settings?.rates ?? FALLBACK_RATES;
  const spending = insightsViewModel(state, { period: 'this-month' }, today);
  return {
    perDay: dailyAllowance(home.safeToSpend, state.rules, today),
    upcoming: upcomingBills(home.owed, state.rules, today, home.currency, rates, Object.fromEntries((state.accounts ?? []).map((a) => [a.id, a.name]))),
    where: { total: spending.total, items: spending.allCategories.slice(0, 4) },
    latest: transactionsViewModel(state, {}, today, 4).groups.flatMap((g) => g.rows).slice(0, 4),
  };
}
