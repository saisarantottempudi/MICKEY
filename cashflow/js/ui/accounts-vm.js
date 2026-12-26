// Accounts screen view-model. Pure: no DOM, no I/O. Balances use entries dated on or before today.
import { accountBalance, amountsOwed, entriesAsOf, instalmentLive, instalmentPaid } from '../ledger.js';
import { convert, FALLBACK_RATES } from '../fx.js';
import { isLiability, isShared } from '../models.js';
import { sharedStatus } from '../split.js';

export const GROUPS = [
  { id: 'cash', title: 'Cash & Banking', types: ['current', 'cash'] },
  { id: 'savings', title: 'Savings & Pots', types: ['savings', 'pot'] },
  { id: 'deposits', title: 'Deposits', types: ['deposit'] },
  { id: 'cards', title: 'Cards & Pay-later', types: ['credit_card', 'pay_later'] },
  {
    id: 'shared', title: 'Shared & owed', types: ['shared'],
    note: 'Counted in net worth: what others owe you adds to it, what you owe takes away. Never counted as money to spend.',
  },
];

const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const byDate = (a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0);

/**
 * {currency, total, groups: [{id, title, note?, total, rows}], hiddenCount, isEmpty}
 * Shared rows also carry direction ('owed'|'owe'|'settled'), statusText and settleBy.
 * total: every live account (hidden too, like Home's net worth) in the display currency.
 * Group totals cover the rows shown. Rows sorted by name; empty groups omitted.
 */
export function accountsViewModel(state, todayIso, { showHidden = false } = {}) {
  const settings = state?.settings ?? {};
  const currency = settings.displayCurrency === 'INR' ? 'INR' : 'GBP';
  const rates = settings.rates ?? FALLBACK_RATES;
  const accounts = live(state?.accounts);
  const entries = entriesAsOf(state?.entries, todayIso);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const owed = amountsOwed(accounts, entries, todayIso); // paid-ness as of today, like the balances

  const rowOf = (a) => {
    const balance = accountBalance(a, entries);
    const due = owed.find((o) => o.accountId === a.id);
    const limit = a.type === 'credit_card' && Number.isFinite(a.creditLimit) && a.creditLimit > 0 ? a.creditLimit : null;
    const row = {
      id: a.id,
      name: String(a.name ?? 'Account'),
      type: a.type,
      currency: a.currency,
      balance,
      converted: convert(balance, a.currency, currency, rates),
      utilisation: limit ? Math.max(0, -balance) / limit : null,
      creditLimit: limit,
      dueDate: due?.dueDate ?? null,
      dueAmount: due?.amount ?? null,
      parentName: a.type === 'pot' ? byId.get(a.parentId)?.name ?? null : null,
      rateAPR: Number.isFinite(a.rateAPR) ? a.rateAPR : null,
      maturityDate: a.maturityDate ?? null,
      hidden: !!a.hidden,
    };
    if (isShared(a)) {
      const st = sharedStatus(balance, a.currency);
      row.direction = st.direction;
      row.statusText = st.text;
      row.settleBy = a.settleBy ?? null;
    }
    if (a.type === 'pay_later') {
      const list = (a.instalments ?? []).map((i, index) => ({ id: i.id ?? null, index, dueDate: i.dueDate, amount: i.amount, paid: instalmentPaid(a, i, entries), live: instalmentLive(a, i, entries), ...(i.payFromId ? { payFromId: i.payFromId } : {}) }))
        .filter((i) => i.live).map(({ live, ...i }) => i);
      row.instalments = [...list.filter((i) => !i.paid).sort(byDate), ...list.filter((i) => i.paid).sort(byDate)];
    }
    return row;
  };

  const total = accounts.reduce((s, a) => s + convert(accountBalance(a, entries), a.currency, currency, rates), 0);
  const shown = accounts.filter((a) => showHidden || !a.hidden);
  const groups = GROUPS.map((g) => {
    const rows = shown.filter((a) => g.types.includes(a.type)).map(rowOf)
      .sort((x, y) => x.name.localeCompare(y.name));
    const sum = rows.reduce((s, r) => s + r.converted, 0);
    const out = { id: g.id, title: g.title, ...(g.note ? { note: g.note } : {}), total: sum, rows };
    // Shared rows show unsigned amounts with words, so the group total does too.
    if (g.id === 'shared') out.totalText = sum === 0 ? 'All settled' : `Net: ${sharedStatus(sum, currency).text.replace(/^They/, 'they').replace(/^You/, 'you')}`;
    return out;
  }).filter((g) => g.rows.length);

  return {
    currency,
    total,
    groups,
    hiddenCount: accounts.filter((a) => a.hidden).length,
    isEmpty: accounts.length === 0,
  };
}

/**
 * Hero label for an account balance: cards and pay-later read as what you owe, credit when overpaid;
 * shared accounts read which way the money is owed.
 */
export function balanceLabel(acc, balance) {
  if (isShared(acc)) return balance > 0 ? 'They owe you' : balance < 0 ? 'You owe' : 'All settled';
  if (!isLiability(acc)) return 'Balance';
  if (balance > 0) return 'Credit';
  return balance === 0 ? 'Nothing owed' : 'You owe';
}
