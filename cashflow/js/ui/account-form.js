// Pure account form logic for the Accounts screen. No DOM, no I/O, never mutates its inputs.
// Errors are Error objects with a user-readable `message` and a `field` naming the input to mark:
// 'type' | 'name' | 'currency' | 'opening' | 'rate' | 'creditLimit' | 'statementDay' | 'dueDay' |
// 'maturityDate' | 'maturesTo' | 'parent' | 'direction' | 'settleBy' | 'instalments' | `instalment-${i}-date` | `instalment-${i}-amount`.
import { parseAmount, parseOpening, symbolMismatch } from '../format.js';
import { newInstalmentId } from './instalments.js';
import { ACCOUNT_TYPES, CURRENCIES, isSpendable } from '../models.js';
import { isIsoDate, looksCommaDecimal, COMMA_DECIMAL_MESSAGE } from './entry-form.js';

export const NAME_MAX = 40;

/** Picker order, labels and one-line descriptions. `icon` names an icon in dom.js. */
export const ACCOUNT_TYPE_INFO = [
  { type: 'current', label: 'Current', icon: 'bank', description: 'Everyday bank account your salary lands in.' },
  { type: 'savings', label: 'Savings', icon: 'piggy', description: 'Money set aside, with an optional interest rate.' },
  { type: 'pot', label: 'Pot', icon: 'pot', description: 'A ring-fenced part of another account, like a holiday pot.' },
  { type: 'deposit', label: 'Deposit', icon: 'lock', description: 'Fixed deposit locked until a maturity date.' },
  { type: 'credit_card', label: 'Credit card', icon: 'card', description: 'Spend now, pay the bill by a due day each month.' },
  { type: 'pay_later', label: 'Pay-later', icon: 'calendar', description: 'A purchase split into dated instalments.' },
  { type: 'cash', label: 'Cash', icon: 'wallet', description: 'Notes and coins in your wallet.' },
  { type: 'shared', label: 'Shared / Splitwise', icon: 'people', description: 'Money you split with others — positive means they owe you' },
];

/** Shared accounts: which way the opening balance points. 'owed' = they owe me (positive). */
export const SHARED_DIRECTIONS = ['owed', 'owe'];

// Fields that only some types carry. On edit they are cleared when no longer set (see editPatch).
const OPTIONAL_FIELDS = ['rateAPR', 'creditLimit', 'statementDay', 'dueDay', 'maturityDate', 'maturesToAccountId', 'parentId', 'instalments', 'settleBy'];

const fail = (message, field) => Object.assign(new Error(message), { field });
const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const blank = (v) => v == null || String(v).trim() === '';

function dayOf(v, message, field) {
  const s = String(v ?? '').trim();
  if (!/^\d{1,2}$/.test(s) || Number(s) < 1 || Number(s) > 28) throw fail(message, field);
  return Number(s);
}

function rateOf(text) {
  const s = String(text ?? '').trim();
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(s) || Number(s) > 100) throw fail('Enter a rate from 0 to 100, like 4.25', 'rate');
  return Number(s);
}

function moneyOf(text, message, field, parse = parseOpening, currency = null) {
  const wrong = symbolMismatch(text, currency);
  if (wrong) throw fail(wrong, field);
  try { return parse(text); } catch {
    throw fail(looksCommaDecimal(text) ? COMMA_DECIMAL_MESSAGE : message, field);
  }
}

const unpaidSum = (list, isPaid = (i) => !!i.paid) => (list ?? []).reduce((s, i) => s + (isPaid(i) ? 0 : i.amount), 0);

/**
 * Form -> Account fields (no id/updatedAt/spendable: the store assigns ids, spendable isn't editable).
 * form: {type, name, currency, openingText, rateText, creditLimitText, statementDay, dueDay,
 *        maturityDate, maturesToAccountId, parentId, instalments: [{id?, dueDate, amountText, paid?}], hidden}
 * existing: the account being edited (its id is excluded from the name check; currency lock).
 * opts: {accounts (live accounts, for name/parent/maturesTo checks), hasEntries}
 *
 * credit_card: openingText is the amount currently owed, stored negative.
 * shared: openingText is a positive amount and `direction` says who owes whom: 'owed' (they owe me,
 * stored positive, the default) or 'owe' (I owe them, stored negative). A minus sign is refused.
 * pay_later: the balance comes from the instalments. On create it is -(sum of unpaid instalments);
 * on edit it moves by the change in the unpaid total, so instalments already paid through the app
 * (a transfer + paid:true) don't get counted twice.
 */
export function accountFromForm(form, existing, opts = {}) {
  const accounts = live(opts.accounts).filter((a) => !existing || a.id !== existing.id);
  const type = form?.type;
  if (!ACCOUNT_TYPES.includes(type)) throw fail('Choose an account type', 'type');

  const name = typeof form.name === 'string' ? form.name.trim() : '';
  if (!name) throw fail('Enter a name', 'name');
  if (name.length > NAME_MAX) throw fail(`Keep the name to ${NAME_MAX} characters or fewer`, 'name');
  if (accounts.some((a) => String(a.name).trim().toLowerCase() === name.toLowerCase())) {
    throw fail('You already have an account with that name', 'name');
  }

  const currency = form.currency;
  if (!CURRENCIES.includes(currency)) throw fail('Choose pounds or rupees', 'currency');
  if (existing && opts.hasEntries && currency !== existing.currency) {
    throw fail('Currency can\'t change once an account has entries', 'currency');
  }

  const out = { name, type, currency, openingBalance: 0, hidden: !!form.hidden };
  const byId = new Map(accounts.map((a) => [a.id, a]));

  if (type !== 'pay_later') {
    const raw = String(form.openingText ?? '').trim();
    if (raw.startsWith('-')) {
      throw fail(type === 'credit_card' ? 'Enter what you owe without a minus sign'
        : type === 'shared' ? 'Enter the amount without a minus sign and choose “I owe them”' : 'Opening balance can’t be negative', 'opening');
    }
    if (type === 'shared' && form.direction != null && !SHARED_DIRECTIONS.includes(form.direction)) {
      throw fail('Choose who owes whom', 'direction');
    }
    const v = moneyOf(raw, type === 'credit_card' ? 'Enter what you owe, like 420.00, or leave it blank' : 'Enter a balance like 1,250.00, or leave it blank', 'opening', parseOpening, form.currency);
    const negate = v !== 0 && (type === 'credit_card' || (type === 'shared' && form.direction === 'owe'));
    out.openingBalance = negate ? -v : v;
  }

  if (type === 'shared' && !blank(form.settleBy)) {
    if (!isIsoDate(form.settleBy)) throw fail('Enter a valid settle-by date, or leave it blank', 'settleBy');
    out.settleBy = form.settleBy;
  }

  if (type === 'savings' && !blank(form.rateText)) out.rateAPR = rateOf(form.rateText);

  if (type === 'deposit') {
    if (blank(form.rateText)) throw fail('Enter the interest rate', 'rate');
    out.rateAPR = rateOf(form.rateText);
    if (!isIsoDate(form.maturityDate)) throw fail('Enter a valid maturity date', 'maturityDate');
    out.maturityDate = form.maturityDate;
    if (!blank(form.maturesToAccountId)) {
      const dst = byId.get(form.maturesToAccountId);
      if (!dst || !isSpendable(dst)) throw fail('Choose an account that can receive the money', 'maturesTo');
      out.maturesToAccountId = dst.id;
    }
  }

  if (type === 'pot') {
    const parent = byId.get(form.parentId);
    if (!parent) throw fail('Choose the account this pot belongs to', 'parent');
    if (parent.type === 'pot') throw fail('A pot can’t sit inside another pot', 'parent');
    if (parent.currency !== currency) throw fail('Choose a parent account in the same currency', 'parent');
    out.parentId = parent.id;
  }

  if (type === 'credit_card') {
    out.statementDay = dayOf(form.statementDay, 'Statement day must be a day from 1 to 28', 'statementDay');
    out.dueDay = dayOf(form.dueDay, 'Due day must be a day from 1 to 28', 'dueDay');
    if (!blank(form.creditLimitText)) {
      if (String(form.creditLimitText).trim().startsWith('-')) throw fail('Enter a credit limit like 2,000, or leave it blank', 'creditLimit');
      out.creditLimit = moneyOf(form.creditLimitText, 'Enter a credit limit like 2,000, or leave it blank', 'creditLimit', parseOpening, form.currency);
    }
  }

  if (type === 'pay_later') {
    const rows = Array.isArray(form.instalments) ? form.instalments : [];
    if (!rows.length) throw fail('Add at least one instalment', 'instalments');
    const list = rows.map((r, i) => {
      if (!isIsoDate(r?.dueDate)) throw fail(`Enter a valid date for instalment ${i + 1}`, `instalment-${i}-date`);
      const amount = moneyOf(r.amountText, `Enter an amount above zero for instalment ${i + 1}`, `instalment-${i}-amount`, parseAmount, form.currency);
      const paidBy = r.paid && typeof r.paidBy === 'string' && r.paidBy ? { paidBy: r.paidBy } : {};
      const plan = { ...(r.payFromId ? { payFromId: r.payFromId } : {}), ...(r.entryId ? { entryId: r.entryId } : {}) };
      return { id: typeof r.id === 'string' && r.id ? r.id : newInstalmentId(), dueDate: r.dueDate, amount, paid: !!r.paid, ...paidBy, ...plan };
    }).sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
    out.instalments = list;
    // opts.isPaid: effective paid state (derived from paying transfers). Each row keeps the paid state
    // it had before this edit, so an amount edit moves the debt by exactly the change and a payment
    // already in the balance is never counted twice.
    const isPaid = opts.isPaid ?? ((i) => !!i.paid);
    const before = new Map((existing?.instalments ?? []).filter((i) => i.id).map((i) => [i.id, isPaid(i)]));
    const paidNow = (i) => (before.has(i.id) ? before.get(i.id) : !!i.paid);
    out.openingBalance = existing?.type === 'pay_later'
      ? (existing.openingBalance ?? 0) - (unpaidSum(list, paidNow) - unpaidSum(existing.instalments, isPaid))
      : -unpaidSum(list);
  }

  return out;
}

/** Patch for store.updateAccount: the new fields plus explicit `undefined` for optional fields now unset. */
export function editPatch(fields) {
  const patch = {};
  for (const k of OPTIONAL_FIELDS) patch[k] = undefined;
  return Object.assign(patch, fields);
}

/** Live records that reference an account: counts of entries and rules, ids of pots, goals and deposits. */
/**
 * Choices for a deposit's "when it matures, move the money to": live spendable accounts other than
 * the deposit itself, sorted by name. Hidden accounts are left out unless already chosen.
 */
export function maturesToOptions(accounts, existing) {
  return live(accounts)
    .filter((a) => isSpendable(a) && a.id !== existing?.id && (!a.hidden || a.id === existing?.maturesToAccountId))
    .sort((x, y) => String(x.name).localeCompare(String(y.name)));
}

export function accountDependents(state, accountId) {
  const refs = (r) => r.accountId === accountId || r.toAccountId === accountId;
  return {
    entries: live(state?.entries).filter(refs).length,
    rules: live(state?.rules).filter(refs).length,
    pots: live(state?.accounts).filter((a) => a.parentId === accountId).map((a) => a.id),
    goals: live(state?.goals).filter((g) => (g.accountIds ?? []).includes(accountId)).map((g) => g.id),
    maturesTo: live(state?.accounts).filter((a) => a.maturesToAccountId === accountId).map((a) => a.id),
  };
}
