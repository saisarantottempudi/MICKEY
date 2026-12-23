// Home screen view-model. Pure: no DOM, no I/O. All money in state.settings.displayCurrency minor units.
import { netWorth, amountsOwed, entriesAsOf } from '../ledger.js';
import { buildForecast, safeToSpendDetail } from '../forecast.js';
import { goalProgress } from '../goals.js';
import { goalStatus } from './goals-vm.js';
import { convert, FALLBACK_RATES } from '../fx.js';
import { effectiveBuffer } from '../settings-logic.js';

const SOON_DAYS = 7;
const FORECAST_DAYS = 90;

const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const utc = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
/** Whole days from a to b (ISO dates). */
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);

export function homeViewModel(state, todayIso) {
  const settings = state.settings ?? {};
  const currency = settings.displayCurrency === 'INR' ? 'INR' : 'GBP';
  const rates = settings.rates ?? FALLBACK_RATES;
  const buffer = effectiveBuffer(settings, currency, rates); // stored with its own currency

  const accounts = live(state.accounts);
  const entries = live(state.entries);
  const rules = live(state.rules);
  const goals = live(state.goals);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const now = entriesAsOf(entries, todayIso); // forecast and goals get every entry and date them themselves

  const owed = amountsOwed(accounts, now, todayIso) // paid-ness as of today, like the balances
    .map((o) => {
      const a = byId.get(o.accountId);
      const daysUntil = daysBetween(todayIso, o.dueDate);
      return {
        accountId: o.accountId,
        accountName: a?.name ?? 'Account',
        amount: convert(o.amount, a?.currency ?? currency, currency, rates),
        dueDate: o.dueDate,
        daysUntil,
        urgency: daysUntil <= SOON_DAYS ? 'soon' : 'later',
      };
    })
    .sort((x, y) => (x.dueDate < y.dueDate ? -1 : x.dueDate > y.dueDate ? 1 : 0));

  const forecast = buildForecast({ accounts, entries, rules, rates, currency, today: todayIso, days: FORECAST_DAYS, buffer });

  const safe = safeToSpendDetail(forecast, buffer);

  const first = [...goals].sort((x, y) => String(x.targetDate).localeCompare(String(y.targetDate)))[0];
  const progress = first ? goalProgress(first, accounts, entries, rates, todayIso) : null;
  const goal = first
    ? {
      ...progress,
      ...goalStatus(first, progress, todayIso),
      id: first.id,
      name: first.name,
      targetAmount: first.targetAmount,
      currency: first.currency,
      targetDate: first.targetDate,
    }
    : null;

  return {
    currency,
    netWorth: netWorth(accounts, now, rates, currency),
    safeToSpend: safe.amount,
    safeLowDate: safe.lowDate, // binding low point (today when today is the lowest)
    safeBelowBuffer: safe.belowBuffer, // today is already under the buffer
    forecastDays: FORECAST_DAYS,
    owed,
    forecast,
    goal,
    buffer,
    isEmpty: accounts.length === 0,
    ratesStale: !!rates.stale,
  };
}

/** Rows for the forecast's "Show as a table": every 7th day, the last day, and the lowest day (flagged). */
export function forecastTableRows(points, lowest) {
  if (!points?.length) return [];
  const rows = points.filter((p, i) => i % 7 === 0 || i === points.length - 1 || (lowest && p.date === lowest.date));
  return rows.map((p) => ({ date: p.date, balance: p.balance, lowest: Boolean(lowest && p.date === lowest.date) }));
}
