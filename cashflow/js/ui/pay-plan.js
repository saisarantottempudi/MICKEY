// How a pay-later purchase will be repaid: one payment or equal monthly shares, and from which account.
// Pure: no DOM, no I/O.
import { addMonths, isIsoDate } from '../format.js';
import { isShared } from '../models.js';
import { newInstalmentId } from './instalments.js';

export const PART_OPTIONS = [1, 2, 3, 4, 6, 12];
const fail = (message, field) => Object.assign(new Error(message), { field });

/** Cards and money accounts that can repay a pay-later purchase in `currency`. */
export function payFromAccounts(accounts, currency) {
  return (accounts ?? []).filter((a) => a && !a.deletedAt && a.currency === currency
    && a.type !== 'pay_later' && a.type !== 'deposit' && !isShared(a));
}

/**
 * The instalments for one purchase. form: {total (minor units), parts, date, firstDate, payFromId, accountId}.
 * Spare pennies go on the first payment.
 */
export function planFromForm(form, accounts, entryId) {
  const { total, parts, date, firstDate, payFromId, accountId } = form;
  const currency = accounts.find((a) => a.id === accountId)?.currency;
  if (!Number.isInteger(total) || total < parts) throw fail('Enter an amount large enough to split', 'amount');
  if (!payFromAccounts(accounts, currency).some((a) => a.id === payFromId)) throw fail('Choose the card or account that will be charged', 'payFrom');
  if (!isIsoDate(firstDate) || firstDate < date) throw fail('Pick a first payment date on or after the purchase', 'firstDate');
  const share = Math.floor(total / parts);
  return Array.from({ length: parts }, (_, i) => ({
    id: newInstalmentId(), dueDate: addMonths(firstDate, i), amount: share + (i === 0 ? total - share * parts : 0),
    paid: false, payFromId, entryId,
  }));
}
