// Pure ledger functions. balance = opening + income - spend +/- transfers; liabilities are negative.
// Shared (split) accounts carry a signed balance either way and count in net worth as they stand.
import { convert } from './fx.js';

const live = (entries) => entries.filter((e) => !e.deletedAt);

/**
 * Live entries dated on or before todayIso. App-wide rule: "now" balances, net worth and dues use
 * only these; future-dated entries are applied by the forecast on their own date.
 */
export function entriesAsOf(entries, todayIso) {
  return (entries ?? []).filter((e) => e && !e.deletedAt && !e.projected && e.date <= todayIso);
}

export function accountBalance(account, entries) {
  let bal = account.openingBalance ?? 0;
  for (const e of live(entries)) {
    if (e.kind === 'income') {
      if (e.accountId === account.id) bal += e.amount;
    } else if (e.kind === 'spend') {
      if (e.accountId === account.id) bal -= e.amount;
    } else if (e.kind === 'transfer') {
      if (e.accountId === account.id) bal -= e.amount;
      if (e.toAccountId === account.id) bal += e.toAmount ?? e.amount;
    }
  }
  return bal;
}

export function netWorth(accounts, entries, rates, displayCurrency) {
  return accounts.reduce(
    (sum, a) => sum + convert(accountBalance(a, entries), a.currency, displayCurrency, rates),
    0,
  );
}

const pad = (n) => String(n).padStart(2, '0');

// Next occurrence of dayOfMonth on/after todayIso, day clamped to the month length.
function nextDueDate(dayOfMonth, todayIso) {
  let [y, m] = todayIso.split('-').map(Number);
  for (let i = 0; i < 2; i++) {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const iso = `${y}-${pad(m)}-${pad(Math.min(dayOfMonth, last))}`;
    if (iso >= todayIso) return iso;
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  throw new Error('unreachable');
}

/**
 * Amounts owed, in each account's own currency (positive minor units), sorted by dueDate.
 * Documented simplification: a credit card's WHOLE owed balance is due on the next dueDay
 * on/after todayIso (no statement-cycle split). pay_later accounts contribute their unpaid
 * instalments (one per instalment) rather than their balance. A shared (split) account you owe on
 * (negative balance) is listed only when it has a settle-by date; what others owe you never is.
 * Instalment paid state is derived (instalmentPaid) from `allEntries` (default: entries). Home,
 * Accounts and the forecast pass entries dated on/before today, so a payment dated in the future
 * leaves its instalment owed until that date (the forecast nets it against the due instead).
 */
export function amountsOwed(accounts, entries, todayIso, allEntries = entries) {
  const out = [];
  for (const a of accounts) {
    if (a.type === 'credit_card') {
      const bal = accountBalance(a, entries);
      if (bal < 0 && a.dueDay) out.push({ accountId: a.id, amount: -bal, dueDate: nextDueDate(a.dueDay, todayIso) });
    } else if (a.type === 'pay_later') {
      for (const i of a.instalments ?? []) {
        if (!instalmentLive(a, i, allEntries) || instalmentPaid(a, i, allEntries)) continue;
        out.push({ accountId: a.id, amount: i.amount, dueDate: i.dueDate, ...(i.payFromId ? { payFromId: i.payFromId } : {}) });
      }
    } else if (a.type === 'shared' && a.settleBy) {
      const bal = accountBalance(a, entries);
      if (bal < 0) out.push({ accountId: a.id, amount: -bal, dueDate: a.settleBy });
    }
  }
  return out.sort((x, y) => (x.dueDate < y.dueDate ? -1 : x.dueDate > y.dueDate ? 1 : 0));
}

/**
 * True only when `saved` is a transfer into this account whose received amount, in the account's
 * currency, is at least the instalment amount.
 */
export function instalmentSettledBy(account, instalment, saved) {
  if (!account || !instalment || !saved) return false;
  if (saved.kind !== 'transfer' || saved.toAccountId !== account.id) return false;
  let received;
  if (Number.isFinite(saved.toAmount)) received = saved.toAmount; // cross-currency: destination units
  else if (!saved.currency || saved.currency === account.currency) received = saved.amount;
  else return false;
  return Number.isFinite(received) && received >= instalment.amount;
}

/**
 * An instalment made by a purchase (entryId) exists only while that purchase is live on this account, so
 * deleting or undoing the purchase takes its payments with it. Hand-entered instalments always count.
 */
export function instalmentLive(account, inst, entries) {
  return !inst?.entryId || (entries ?? []).some((e) => e.id === inst.entryId && !e.deletedAt && e.accountId === account.id);
}

/**
 * Effective paid state of a pay-later instalment (final review ruling): paid is DERIVED.
 * paid without paidBy (legacy, or marked by hand) stays paid; with paidBy (the paying transfer's id)
 * it is paid only while that entry is live and still settles the instalment. Deleting, undoing or
 * editing the transfer below the amount therefore makes it owed again, automatically.
 */
export function instalmentPaid(account, inst, entries) {
  if (!inst?.paid) return false;
  if (!inst.paidBy) return true;
  const e = (entries ?? []).find((x) => x && x.id === inst.paidBy);
  return !!e && !e.deletedAt && instalmentSettledBy(account, inst, e);
}

/** The account's instalments with their effective paid state (paidBy dropped when not paid). */
export function effectiveInstalments(account, entries) {
  return (account?.instalments ?? []).map((i) => {
    if (instalmentPaid(account, i, entries)) return { ...i, paid: true };
    const { paidBy, ...rest } = i;
    return { ...rest, paid: false };
  });
}

/** Totals of `spend` entries only, within inclusive [from, to], converted to displayCurrency. */
export function spendByCategory(entries, { from, to }, rates, displayCurrency) {
  const out = {};
  for (const e of live(entries)) {
    if (e.kind !== 'spend' || e.date < from || e.date > to) continue;
    const id = e.categoryId ?? 'other';
    out[id] = (out[id] ?? 0) + convert(e.amount, e.currency, displayCurrency, rates);
  }
  return out;
}
