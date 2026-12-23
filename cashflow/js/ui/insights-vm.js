// Insights view-model. Pure: no DOM, no I/O. Money in display-currency minor units, converted at the
// CURRENT rates (not the rate on each entry's date; the screen says so). Only `spend` entries count
// toward categories (a card bill payment is a transfer, not spend), and only entries dated <= today.
import { entriesAsOf } from '../ledger.js';
import { convert, FALLBACK_RATES } from '../fx.js';
import { addDays, addMonths } from '../format.js';
import { categoryResolver } from '../categories.js';

export const TOP_N = 6;
const MIN_MONTHS = 6;
export const PERIODS = [
  { id: 'this-month', label: 'This month', months: 1 },
  { id: 'last-month', label: 'Last month', months: 1 },
  { id: 'last-3-months', label: 'Last 3 months', months: 3 },
  { id: 'last-12-months', label: 'Last 12 months', months: 12 },
];

const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
const monthEnd = (iso) => addMonths(`${iso.slice(0, 7)}-31`, 0);
const utc = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** {from, to} of a preset (inclusive ISO dates). Unknown ids mean this month. */
export function periodRange(id, todayIso) {
  const p = PERIODS.find((x) => x.id === id) ?? PERIODS[0];
  if (p.id === 'last-month') {
    const from = addMonths(monthStart(todayIso), -1);
    return { from, to: monthEnd(from) };
  }
  return { from: addMonths(monthStart(todayIso), -(p.months - 1)), to: todayIso };
}

// The comparison window: the same span immediately before.
function previousRange(periodId, range) {
  const p = PERIODS.find((x) => x.id === periodId);
  if (p?.id === 'last-month') {
    const from = addMonths(range.from, -1);
    return { from, to: monthEnd(from) };
  }
  if (p) return { from: addMonths(range.from, -p.months), to: addMonths(range.to, -p.months) };
  const days = Math.round((utc(range.to) - utc(range.from)) / 86400000);
  const to = addDays(range.from, -1);
  return { from: addDays(to, -days), to };
}

/** Integer percentages that sum to exactly 100 (largest remainder). */
function shares(amounts, total) {
  if (!total) return amounts.map(() => 0);
  const raw = amounts.map((a) => (a / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((s, x) => s + x, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k][1]] += 1;
  return out;
}

function change(now, before) {
  if (!before) return { dir: 'new', pct: null, previous: 0, text: 'New this period' };
  const pct = Math.round((Math.abs(now - before) / before) * 100);
  if (pct === 0) return { dir: 'same', pct: 0, previous: before, text: '■ no change' };
  return now > before
    ? { dir: 'up', pct, previous: before, text: `▲ up ${pct}%` }
    : { dir: 'down', pct, previous: before, text: `▼ down ${pct}%` };
}

/**
 * opts: {period} (a PERIODS id) or {from, to}. Returns
 * {currency, period, range, previous, total, income, savingsRate, byCategory, allCategories,
 *  monthly: [{month, label, income, spend, net}], monthlyTrend: [{month, amount}], biggest, isEmpty, hasEntries}
 */
export function insightsViewModel(state, opts = {}, todayIso) {
  const settings = state?.settings ?? {};
  const currency = settings.displayCurrency === 'INR' ? 'INR' : 'GBP';
  const rates = settings.rates ?? FALLBACK_RATES;
  const periodId = opts.from && opts.to ? null : (PERIODS.find((p) => p.id === opts.period) ?? PERIODS[0]).id;
  const range = periodId ? periodRange(periodId, todayIso) : { from: opts.from, to: opts.to };
  const previous = previousRange(periodId, range);
  const names = new Map(live(state?.accounts).map((a) => [a.id, a.name]));
  const all = entriesAsOf(state?.entries, todayIso);
  const conv = (e) => convert(e.amount, e.currency, currency, rates);
  const within = (e, r) => e.date >= r.from && e.date <= r.to;
  const resolve = categoryResolver(settings);
  const cat = (id) => resolve('spend', id);

  const spends = all.filter((e) => e.kind === 'spend' && within(e, range));
  const sums = new Map();
  for (const e of spends) {
    const id = cat(e.categoryId).id;
    sums.set(id, (sums.get(id) ?? 0) + conv(e));
  }
  const before = new Map();
  for (const e of all) {
    if (e.kind !== 'spend' || !within(e, previous)) continue;
    const id = cat(e.categoryId).id;
    before.set(id, (before.get(id) ?? 0) + conv(e));
  }
  const total = [...sums.values()].reduce((s, x) => s + x, 0);
  const sorted = [...sums.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const pcts = shares(sorted.map(([, a]) => a), total);
  const allCategories = sorted.map(([id, amount], i) => {
    const c = cat(id);
    return { categoryId: id, label: c.label, icon: c.icon, hidden: c.hidden, amount, pct: pcts[i], change: change(amount, before.get(id) ?? 0) };
  });
  let byCategory = allCategories;
  if (allCategories.length > TOP_N + 1) {
    const rest = allCategories.slice(TOP_N);
    byCategory = [...allCategories.slice(0, TOP_N), {
      categoryId: null, isRollup: true, label: `${rest.length} more categories`, icon: null, count: rest.length,
      ids: rest.map((c) => c.categoryId),
      amount: rest.reduce((s, c) => s + c.amount, 0), pct: rest.reduce((s, c) => s + c.pct, 0), change: null,
    }];
  }

  const income = all.filter((e) => e.kind === 'income' && within(e, range)).reduce((s, e) => s + conv(e), 0);
  const savingsRate = income > 0 ? Math.round(((income - total) / income) * 100) : null;

  // Months: those of the period, at least MIN_MONTHS, ending with the period's last month.
  const span = periodId ? PERIODS.find((p) => p.id === periodId).months
    : Math.max(1, (Number(range.to.slice(0, 4)) - Number(range.from.slice(0, 4))) * 12 + Number(range.to.slice(5, 7)) - Number(range.from.slice(5, 7)) + 1);
  const count = Math.max(MIN_MONTHS, span);
  const lastMonth = monthStart(range.to);
  const monthly = [];
  for (let k = count - 1; k >= 0; k--) {
    const m = addMonths(lastMonth, -k).slice(0, 7);
    monthly.push({ month: m, label: MONTHS[Number(m.slice(5, 7)) - 1], income: 0, spend: 0, net: 0 });
  }
  const byMonth = new Map(monthly.map((m) => [m.month, m]));
  for (const e of all) {
    const m = byMonth.get(e.date.slice(0, 7));
    if (!m) continue;
    if (e.kind === 'income') m.income += conv(e);
    else if (e.kind === 'spend') m.spend += conv(e);
  }
  for (const m of monthly) m.net = m.income - m.spend;

  const biggest = spends.map((e) => ({ e, amount: conv(e) }))
    .sort((a, b) => b.amount - a.amount || b.e.date.localeCompare(a.e.date) || String(a.e.id).localeCompare(String(b.e.id)))
    .slice(0, 5)
    .map(({ e, amount }) => {
      const c = cat(e.categoryId);
      return {
        id: e.id, categoryId: c.id, label: c.label, icon: c.icon, amount, date: e.date, note: e.note ?? '',
        accountName: names.get(e.accountId) ?? 'Deleted account', originalAmount: e.amount, originalCurrency: e.currency,
      };
    });

  return {
    currency,
    period: periodId,
    range,
    previous,
    total,
    income,
    savingsRate,
    byCategory,
    allCategories,
    monthly,
    monthlyTrend: monthly.map((m) => ({ month: m.month, amount: m.spend })),
    biggest,
    isEmpty: total === 0,
    hasEntries: all.length > 0,
  };
}
