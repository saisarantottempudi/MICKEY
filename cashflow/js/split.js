// Split bills with a "shared" account (Splitwise-style either-way balance). Pure: no DOM, no I/O.
// Balance of a shared account: positive = others owe you, negative = you owe them.
// Flows (no new entry kinds):
//   - You paid the whole bill: spend of YOUR share from the paying account + transfer of the others'
//     share from the paying account INTO the shared account (they owe you more). The two records carry
//     the same `splitGroup` id. splitEntries builds the pair.
//   - Someone else paid: spend of your share FROM the shared account (you owe them more).
//   - Settle up: a transfer between a spendable account and the shared account (settleUpPlan).
import { parseOpening, formatMoney, looksCommaDecimal, COMMA_DECIMAL_MESSAGE, symbolMismatch } from './format.js';
import { isShared, isSpendable } from './models.js';
import { accountBalance, entriesAsOf } from './ledger.js';
import { entryFromForm } from './ui/entry-form.js';

export const SPLIT_GROUP_MAX = 40;
export const MIN_PEOPLE = 2;
export const MAX_PEOPLE = 20;

const fail = (message, field) => Object.assign(new Error(message), { field });
const isMinor = (v) => Number.isSafeInteger(v);

/**
 * My share of an equal split between `people` (2 to 20, including me). Rounding rule: the others each
 * owe the same whole share, floor(total / people); the remainder pence go to me, the payer. So £10.00 / 3
 * is my share £3.34 and the flatmates owe £6.66 (2 x £3.33). A bill too small to give everyone at least
 * 1p throws with a way out (type your share instead).
 */
export function equalShare(total, people) {
  if (!Number.isInteger(people) || people < MIN_PEOPLE || people > MAX_PEOPLE) {
    throw fail(`Enter how many people share the bill, ${MIN_PEOPLE} to ${MAX_PEOPLE}`, 'people');
  }
  if (!isMinor(total) || total <= 0) throw fail('Enter an amount above zero', 'amount');
  const each = Math.floor(total / people);
  if (each === 0) throw fail(`Too small to split equally between ${people}. Type your share instead (0 if you paid for everyone).`, 'people');
  return total - each * (people - 1);
}

/**
 * {total, myShare, accountId, sharedId, currency, date, categoryId, note?, splitGroup} -> [spend, transfer]
 * Amounts are integer minor units; spend.amount + transfer.amount === total exactly.
 * myShare 0 is allowed (you paid for the others entirely): only the transfer is returned.
 * myShare must be below the total: a bill that is all yours is a plain spend, not a split.
 */
export function splitEntries({ total, myShare, accountId, sharedId, currency, date, categoryId, note, splitGroup }) {
  if (!isMinor(total) || total <= 0) throw fail('Enter an amount above zero', 'amount');
  if (!isMinor(myShare) || myShare < 0) throw fail('Enter your share, like 3.34, or 0 if you paid for everyone', 'myShare');
  if (myShare >= total) throw fail('Your share is the whole bill. Turn off Split this bill to record it as plain spending.', 'myShare');
  if (typeof splitGroup !== 'string' || !splitGroup || splitGroup.length > SPLIT_GROUP_MAX) throw new Error('splitGroup must be 1-40 characters');
  const text = typeof note === 'string' ? note.trim() : '';
  const extra = text ? { note: text } : {};
  const out = [];
  if (myShare > 0) out.push({ kind: 'spend', accountId, amount: myShare, currency, categoryId, date, ...extra, splitGroup });
  out.push({ kind: 'transfer', accountId, toAccountId: sharedId, amount: total - myShare, currency, date, ...extra, splitGroup });
  return out;
}

/**
 * Add-sheet form -> split records. form: entryFromForm's spend fields plus {sharedId, myShareText}.
 * The bill itself is validated by entryFromForm (same messages and field order as a plain spend).
 */
export function splitFromForm(form, accounts, settings, splitGroup) {
  if (form?.kind !== 'spend') throw fail('Only spending can be split', 'kind');
  const bill = entryFromForm(form, accounts, settings);
  const live = (accounts ?? []).filter((a) => a && !a.deletedAt);
  const src = live.find((a) => a.id === bill.accountId);
  if (isShared(src)) throw fail('Pay the bill from your own account, not the shared one', 'account');
  const shared = live.find((a) => a.id === form.sharedId);
  if (!shared || !isShared(shared)) throw fail('Choose who you split it with', 'shared');
  if (shared.currency !== src.currency) throw fail(`Choose a shared account in the same currency (${src.currency})`, 'shared');
  const raw = String(form.myShareText ?? '').trim();
  if (!raw) throw fail('Enter your share, like 3.34, or 0 if you paid for everyone', 'myShare');
  let myShare;
  const wrong = symbolMismatch(raw, bill.currency);
  if (wrong) throw fail(wrong, 'myShare');
  try { myShare = parseOpening(raw); } catch {
    throw fail(looksCommaDecimal(raw) ? COMMA_DECIMAL_MESSAGE : 'Enter your share, like 3.34, or 0 if you paid for everyone', 'myShare');
  }
  return splitEntries({
    total: bill.amount, myShare, accountId: bill.accountId, sharedId: shared.id, currency: bill.currency,
    date: bill.date, categoryId: bill.categoryId, note: bill.note, splitGroup,
  });
}

/** The other live record of a split pair, or null. */
export function splitPartner(entries, entry) {
  if (!entry?.splitGroup) return null;
  return (entries ?? []).find((e) => e && !e.deletedAt && e.id !== entry.id && e.splitGroup === entry.splitGroup) ?? null;
}

/** Direction in words (never colour alone): {direction: 'owed'|'owe'|'settled', text}. */
export function sharedStatus(balance, currency) {
  if (balance > 0) return { direction: 'owed', text: `They owe you ${formatMoney(balance, currency)}` };
  if (balance < 0) return { direction: 'owe', text: `You owe ${formatMoney(-balance, currency)}` };
  return { direction: 'settled', text: 'All settled' };
}

/**
 * The Add-sheet transfer for "Settle up" on a shared account, or null when settled. The other side is a
 * visible spendable account in the SAME currency (the last-used one if it qualifies, else the first by
 * name), so the prefilled amount is always in the right currency. You owe (balance < 0): from that
 * account INTO the shared one. They owe you (balance > 0): FROM the shared account into yours.
 * No such account: {blocked: message} and nothing is prefilled.
 */
export function settleUpPlan(account, balance, accounts, lastId) {
  if (!balance) return null;
  const options = (accounts ?? [])
    .filter((a) => a && !a.deletedAt && !a.hidden && isSpendable(a) && a.currency === account.currency)
    .sort((x, y) => String(x.name).localeCompare(String(y.name)));
  if (!options.length) {
    const cur = account.currency === 'INR' ? 'rupees' : 'pounds';
    return { blocked: `To settle up, add a current, savings or cash account in ${cur} first.` };
  }
  const mine = (options.find((a) => a.id === lastId) ?? options[0]).id;
  return balance < 0
    ? { kind: 'transfer', accountId: mine, toAccountId: account.id, amount: -balance, note: 'Settle up' }
    : { kind: 'transfer', accountId: account.id, toAccountId: mine, amount: balance, note: 'Settle up' };
}

/** Undo of a split add: the saved records that are still live (one half may have been deleted since). */
export function splitUndoIds(entries, saved) {
  const live = new Set((entries ?? []).filter((e) => e && !e.deletedAt).map((e) => e.id));
  return (saved ?? []).map((r) => r.id).filter((id) => live.has(id));
}

/**
 * After saving `entry`: shared accounts it touches whose balance (entries dated <= today) is now exactly
 * 0 and whose settle-by date has passed. Their settle-by should be cleared, so a later debt isn't
 * instantly overdue.
 */
export function settleByToClear(accounts, entries, entry, todayIso) {
  if (!entry || entry.kind !== 'transfer') return [];
  const now = entriesAsOf(entries, todayIso);
  return (accounts ?? [])
    .filter((a) => a && !a.deletedAt && isShared(a) && (a.id === entry.accountId || a.id === entry.toAccountId))
    .filter((a) => a.settleBy && a.settleBy < todayIso && accountBalance(a, now) === 0)
    .map((a) => a.id);
}
