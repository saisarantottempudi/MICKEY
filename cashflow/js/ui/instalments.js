// Pay-later instalments: stable ids, "does this payment settle it?", and marking paid / unpaid.
// Pure except markInstalment, which takes the store as a parameter. Paid state is derived:
// instalmentPaid / effectiveInstalments in js/ledger.js.
import { instalmentLive, instalmentPaid } from '../ledger.js';

/** Short random id for an instalment (stable across edits and reordering). */
export function newInstalmentId() {
  const rnd = globalThis.crypto?.getRandomValues
    ? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(6)), (b) => (b % 36).toString(36)).join('')
    : Math.random().toString(36).slice(2, 8);
  return `i${rnd}`;
}

/** Copy of the list with an id on every instalment; existing ids are kept. */
export function withInstalmentIds(list) {
  return (list ?? []).map((i) => ({ ...i, id: i.id || newInstalmentId() }));
}

const byDue = (a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0);

/** The (effectively) unpaid instalment due first (ties keep list order), or null. */
export function earliestUnpaid(account, entries = []) {
  const unpaid = (account?.instalments ?? []).filter((i) => instalmentLive(account, i, entries) && !instalmentPaid(account, i, entries));
  return unpaid.length ? [...unpaid].sort(byDue)[0] : null;
}

export { instalmentSettledBy } from '../ledger.js';

/**
 * Find an instalment by ref: {id} first; for legacy data without ids, {index, dueDate, amount}
 * (index checked first, then the first match with the expected paid state).
 */
export function findInstalment(list, ref, wantPaid) {
  if (!ref) return -1;
  if (ref.id) {
    const at = list.findIndex((i) => i.id === ref.id);
    if (at >= 0) return at;
  }
  const same = (i) => i && i.dueDate === ref.dueDate && i.amount === ref.amount
    && (wantPaid === undefined || !!i.paid === !wantPaid);
  if (Number.isInteger(ref.index) && same(list[ref.index])) return ref.index;
  return list.findIndex(same);
}

/**
 * New instalments list with the referenced one set to `paid` (ids filled in where missing),
 * plus the id of that instalment; null when it can't be found.
 */
export function setInstalmentPaid(list, ref, paid, paidBy = null) {
  const out = withInstalmentIds(list);
  const at = findInstalment(out, ref, paid);
  if (at < 0) return null;
  const { paidBy: _old, ...rest } = out[at];
  out[at] = paid && paidBy ? { ...rest, paid, paidBy } : { ...rest, paid };
  return { instalments: out, id: out[at].id };
}

/**
 * Store write: mark the referenced instalment paid / unpaid. paidBy = the paying transfer's id (omit
 * for a manual mark). Resolves to its id (or null).
 */
export async function markInstalment(store, accountId, ref, paid, paidBy = null) {
  const acc = store.state.accounts.find((a) => a.id === accountId && !a.deletedAt);
  if (!acc) return null;
  const next = setInstalmentPaid(acc.instalments, ref, paid, paidBy);
  if (!next) return null;
  await store.updateAccount(accountId, { instalments: next.instalments });
  return next.id;
}
