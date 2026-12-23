// Cashflow forecast and "can I afford it". Pure functions, no I/O.
// All amounts are integer minor units of the display currency (input.currency).
// Forecast balance = sum of spendable accounts (isSpendable); cards/pay-later and shared (split)
// accounts are not spendable. Spend from a shared account moves no cash; transfers to/from one do.
// A negative shared balance with a settle-by date is a due (amountsOwed), netted against future
// settle-up transfers into that account (see runForecast).
import { addDays } from './format.js';
import { convert } from './fx.js';
import { isSpendable, isLiability } from './models.js';
import { accountBalance, amountsOwed } from './ledger.js';
import { expandRecurring, projectInterest, maturityEvents } from './recurring.js';

const DEFAULT_DAYS = 90;
const MAX_DAYS = 365;
const HISTORY_DAYS = 90;

// Whole days from a to b (ISO dates), UTC-based.
const dayDiff = (a, b) => {
  const t = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400000);
};

/**
 * Display-currency change to the spendable total caused by one income/spend/transfer event.
 * Effect rules (documented simplifications):
 * - income into a spendable account: inflow.
 * - spend from a spendable account: outflow.
 * - spend on a liability (card/pay-later): outflow on the occurrence date ("paid when incurred").
 * - transfer spendable->spendable: no net change; spendable->non-spendable (pot, deposit): outflow;
 *   non-spendable->spendable: inflow.
 * - transfer INTO a credit card: ignored; repayment is already modelled by the card due from amountsOwed.
 * - transfer spendable -> pay-later: outflow on its own date; runForecast nets it against that account's
 *   instalment dues (earliest first), so a future instalment payment is counted exactly once.
 * - transfer FROM a liability (e.g. cash advance): ignored; consistent with "paid when incurred",
 *   the cash in and the eventual repayment net to zero.
 */
function eventDelta(e, byId, toDisplay) {
  const src = byId.get(e.accountId);
  const srcSpendable = !!src && isSpendable(src);
  const out = () => toDisplay(e.amount, e.currency ?? src?.currency);
  if (e.kind === 'income') return srcSpendable ? out() : 0;
  if (e.kind === 'spend') return srcSpendable || (src && isLiability(src)) ? -out() : 0;
  if (e.kind !== 'transfer') return 0;
  const dst = byId.get(e.toAccountId);
  if (dst?.type === 'pay_later' && srcSpendable) return -out();
  if ((dst && isLiability(dst)) || (src && isLiability(src))) return 0;
  const dstSpendable = !!dst && isSpendable(dst);
  if (srcSpendable && dstSpendable) return 0;
  if (srcSpendable) return -out();
  if (dstSpendable) return e.toAmount != null ? toDisplay(e.toAmount, dst.currency) : out();
  return 0;
}

/** Trailing-90-day non-recurring spend total, in display currency (spend entries on any account). */
function variableSpendTotal(history, today, toDisplay) {
  const from = addDays(today, -(HISTORY_DAYS - 1));
  let total = 0;
  for (const e of history) {
    // Entries tied to a recurring rule are excluded: the rule itself is projected.
    if (e.kind !== 'spend' || e.recurringId || e.date < from || e.date > today) continue;
    total += toDisplay(e.amount, e.currency);
  }
  return total;
}

/**
 * Core walk. extraOutflows: [{date, amount}] in display currency (used by canAfford). An outflow
 * dated today (or earlier) comes off today's balance (point 0) and every point after it; a later one
 * on its own date. Never mutates input.
 */
function runForecast(input, extraOutflows = []) {
  const { accounts = [], entries = [], rules = [], rates, currency, today } = input;
  const days = input.days ?? DEFAULT_DAYS;
  const first = addDays(today, 1);
  const end = addDays(today, days);
  const toDisplay = (minor, from) => convert(minor, from ?? currency, currency, rates);
  const byId = new Map(accounts.map((a) => [a.id, a]));

  const live = entries.filter((e) => !e.deletedAt && !e.projected);
  const history = live.filter((e) => e.date <= today);
  const future = live.filter((e) => e.date > today && e.date <= end);

  const balances = {};
  for (const a of accounts) balances[a.id] = accountBalance(a, history);
  const start = accounts
    .filter(isSpendable)
    .reduce((sum, a) => sum + toDisplay(balances[a.id], a.currency), 0);

  const deltas = new Map();
  // Events dated before the first forecast day (e.g. an overdue instalment) land on the first day.
  const add = (date, amount) => {
    if (days < 1 || !amount) return;
    const d = date < first ? first : date;
    if (d > end) return;
    deltas.set(d, (deltas.get(d) ?? 0) + amount);
  };

  const events = [...future];
  if (days >= 1) {
    events.push(...expandRecurring(rules, first, end));
    // Interest: simple monthly on the starting balance, spendable accounts only.
    for (const a of accounts) {
      if (isSpendable(a) && a.rateAPR) events.push(...projectInterest(a, balances[a.id], first, end));
    }
    // Maturities use deposit balances from history (no accrued interest added).
    events.push(...maturityEvents(accounts, balances, first, end));
  }
  for (const e of events) add(e.date, eventDelta(e, byId, toDisplay));

  // Future transfers from spendable cash into an account, in that account's currency.
  const paidIn = (accId) => events.reduce((sum, e) => sum
    + (e.kind === 'transfer' && e.toAccountId === accId && isSpendable(byId.get(e.accountId) ?? {}) ? (e.toAmount ?? e.amount) : 0), 0);
  // Pay-later: instalment paid-ness from history only (a payment dated after today hasn't happened yet),
  // then future payments are netted against the dues earliest first (see eventDelta).
  const payLaterPool = new Map();
  for (const due of amountsOwed(accounts, history, today)) {
    const acc = byId.get(due.accountId);
    let amount = due.amount;
    if (acc?.type === 'pay_later') {
      if (!payLaterPool.has(acc.id)) payLaterPool.set(acc.id, paidIn(acc.id));
      const pool = payLaterPool.get(acc.id);
      const used = Math.min(pool, amount);
      payLaterPool.set(acc.id, pool - used);
      amount -= used;
    }
    if (acc?.type === 'shared') {
      // Only transfers from spendable accounts (real cash going out) are netted.
      // Settle-by due on a shared account (what you owe as of today). Future transfers into it count on
      // their own date (eventDelta: spendable -> non-spendable is an outflow) and are netted against the
      // due, so a settle-up is never counted twice: total outflow = transfers + max(0, owed - transfers).
      // (Cards differ: transfers into a card are ignored and the whole balance is due on the due day.)
      amount = Math.max(0, amount - paidIn(acc.id));
    }
    add(due.dueDate, -toDisplay(amount, acc?.currency));
  }
  let todayOut = 0;
  for (const o of extraOutflows) {
    if (o.date <= today) todayOut += o.amount;
    else add(o.date, -o.amount);
  }

  // Variable spend assumed paid from spendable cash immediately; applied cumulatively so
  // per-day rounding never drifts.
  const variable = variableSpendTotal(history, today, toDisplay);

  const points = [];
  let running = start;
  for (let i = 0; i <= days; i++) {
    const date = addDays(today, i);
    if (i > 0) running += deltas.get(date) ?? 0;
    points.push({ date, balance: running - todayOut - Math.round((variable * i) / HISTORY_DAYS) });
  }
  return { points, lowest: lowestPoint(points), estimated: variable > 0 };
}

// Minimum balance point, earliest date on ties.
function lowestPoint(points) {
  let low = points[0];
  for (const p of points) if (p.balance < low.balance) low = p;
  return { date: low.date, balance: low.balance };
}

/** buildForecast(input) -> {points: {date, balance}[], lowest, estimated}. days default 90 (91 points). */
export function buildForecast(input) {
  return runForecast(input);
}

/**
 * Re-run the forecast with the purchase as an outflow on purchase.date.
 * Dates on/before today use the first forecast day; dates beyond the horizon extend it, capped at
 * 365 days (a purchase beyond the cap is applied on the last day, the conservative choice).
 */
export function canAfford(input, purchase) {
  const days = input.days ?? DEFAULT_DAYS;
  const needed = dayDiff(input.today, purchase.date);
  const horizon = Math.max(days, 1, Math.min(MAX_DAYS, needed));
  const end = addDays(input.today, horizon);
  const date = purchase.date > end ? end : purchase.date;
  const amount = convert(purchase.amount, purchase.currency, input.currency, input.rates);
  const { lowest } = runForecast({ ...input, days: horizon }, [{ date, amount }]);
  const buffer = input.buffer ?? 0;
  const affordable = lowest.balance >= 0;
  return {
    affordable,
    lowest,
    shortfall: Math.max(0, -lowest.balance),
    breachesBuffer: affordable && lowest.balance < buffer,
  };
}

/**
 * Safe to spend now: the largest purchase made today that Can I afford still calls "yes" (no
 * shortfall, buffer kept) - one source of truth with canAfford over the same horizon. A purchase
 * today lowers today's balance and every later point, so
 * amount = lowest(all points, today included) - buffer, floored at 0.
 * lowDate: the binding low point (earliest on ties; today when today is the lowest).
 * belowBuffer: today's balance is already under the buffer.
 */
export function safeToSpendDetail(forecast, buffer = 0) {
  const pts = forecast?.points ?? [];
  if (!pts.length) return { amount: 0, lowDate: null, belowBuffer: false };
  const low = lowestPoint(pts);
  return { amount: Math.max(0, low.balance - buffer), lowDate: low.date, belowBuffer: pts[0].balance < buffer };
}

/** Safe-to-spend amount (see safeToSpendDetail). */
export function safeToSpend(forecast, buffer = 0) {
  return safeToSpendDetail(forecast, buffer).amount;
}
