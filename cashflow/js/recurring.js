// Projection helpers: recurring rules, deposit interest, deposit maturities.
// All outputs are Entry-shaped with `projected: true` and deterministic ids.
import { addDays, addMonths } from './format.js';

const pad = (n) => String(n).padStart(2, '0');
const ym = (iso) => iso.slice(0, 7);
const nextYm = (s) => addMonths(`${s}-01`, 1).slice(0, 7);
// Last day of a "YYYY-MM" month (addMonths clamps day 31 to month length).
const monthEnd = (s) => addMonths(`${s}-31`, 0);
// Whole days between two ISO dates, computed in UTC (no local-time math).
const dayDiff = (a, b) => {
  const t = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400000);
};
// Round half away from zero.
const roundHalfAway = (x) => Math.sign(x) * Math.round(Math.abs(x));

function projectedFromRule(rule, date) {
  const e = {
    id: `${rule.id}@${date}`,
    kind: rule.kind,
    date,
    accountId: rule.accountId,
    amount: rule.amount,
    currency: rule.currency,
    updatedAt: 0,
    projected: true,
  };
  if (rule.categoryId) e.categoryId = rule.categoryId;
  if (rule.note) e.note = rule.note;
  if (rule.toAccountId) e.toAccountId = rule.toAccountId;
  if (rule.toAmount != null) e.toAmount = rule.toAmount;
  if (rule.rate != null) e.rate = rule.rate;
  return e;
}

function occurrences(rule, from, to) {
  const last = rule.endDate && rule.endDate < to ? rule.endDate : to;
  const out = [];
  const start = rule.startDate;
  if (last < from || last < start) return out;
  const push = (d) => { if (d >= start && d >= from && d <= last) out.push(d); };

  if (rule.frequency === 'weekly') {
    let d = start;
    if (from > start) d = addDays(start, Math.ceil(dayDiff(start, from) / 7) * 7);
    for (; d <= last; d = addDays(d, 7)) push(d);
  } else if (rule.frequency === 'monthly') {
    const dom = rule.dayOfMonth ?? Number(start.slice(8, 10));
    for (let m = ym(start > from ? start : from); m <= ym(last); m = nextYm(m)) {
      push(addMonths(`${m}-${pad(dom)}`, 0)); // addMonths clamps to month length
    }
  } else if (rule.frequency === 'yearly') {
    const md = start.slice(5);
    for (let y = Number(start.slice(0, 4)); y <= Number(last.slice(0, 4)); y++) {
      push(addMonths(`${String(y).padStart(4, '0')}-${md}`, 0)); // Feb 29 -> Feb 28 in non-leap years
    }
  }
  return out;
}

/** Expand recurring rules into projected entries within [from, to] inclusive, sorted by date then rule order. */
export function expandRecurring(rules, from, to) {
  const all = [];
  rules.forEach((rule, i) => {
    for (const date of occurrences(rule, from, to)) all.push({ i, e: projectedFromRule(rule, date) });
  });
  all.sort((a, b) => (a.e.date < b.e.date ? -1 : a.e.date > b.e.date ? 1 : a.i - b.i));
  return all.map((x) => x.e);
}

/**
 * Project interest as one income entry (category `interest`) per month-end in [from, to].
 * Documented simplification: monthly, simple (not compounded), on the balance passed in:
 * round(balance * rateAPR / 100 / 12), rounded half away from zero.
 */
export function projectInterest(account, balance, from, to) {
  const rate = account.rateAPR;
  if (!(rate > 0) || !(balance > 0)) return [];
  const amount = roundHalfAway((balance * rate) / 100 / 12);
  if (amount <= 0) return [];
  const out = [];
  for (let m = ym(from); m <= ym(to); m = nextYm(m)) {
    const date = monthEnd(m);
    if (date < from || date > to) continue;
    out.push({
      id: `${account.id}:interest@${date}`,
      kind: 'income',
      date,
      accountId: account.id,
      amount,
      currency: account.currency,
      categoryId: 'interest',
      updatedAt: 0,
      projected: true,
    });
  }
  return out;
}

/**
 * For deposits maturing in [from, to] with a destination account, emit a transfer of the
 * deposit's projected balance (balances[account.id]) on the maturity date. toAmount is left
 * unset; the forecast converts across currencies.
 */
export function maturityEvents(accounts, balances, from, to) {
  const out = [];
  for (const a of accounts) {
    if (a.type !== 'deposit' || !a.maturityDate || !a.maturesToAccountId) continue;
    if (a.maturityDate < from || a.maturityDate > to) continue;
    const bal = balances[a.id];
    if (bal == null || !(bal > 0)) continue;
    out.push({
      id: `${a.id}:maturity@${a.maturityDate}`,
      kind: 'transfer',
      date: a.maturityDate,
      accountId: a.id,
      toAccountId: a.maturesToAccountId,
      amount: bal,
      currency: a.currency,
      updatedAt: 0,
      projected: true,
    });
  }
  return out.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
}
