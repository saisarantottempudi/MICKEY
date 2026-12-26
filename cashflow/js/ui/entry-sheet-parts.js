// Shared pieces of the Add / Edit entry sheet (add-entry.js) and the Activity screen: account
// ordering, toast wording, delete-with-undo, the empty body. DOM helpers only; no form state.
import { h, icon, toast, openSheet } from './dom.js';
import { splitPartner, settleByToClear } from '../split.js';
import { isLiability } from '../models.js';
import { categoryLabel as liveLabel } from '../categories.js';
import { formatMoney, today as localToday } from '../format.js';
import { earliestUnpaid, instalmentSettledBy, markInstalment } from './instalments.js';

export const LAST_KEY = 'cashflow.lastAccount'; // device-local, never synced
export const SYMBOL = { GBP: '£', INR: '₹' };
export const STORE_ERRORS = {
  UnknownAccount: ['That account no longer exists. Choose another one.', 'account'],
  InvalidTransfer: ['Choose two different accounts', 'toAccount'],
  NotFound: ['This entry was deleted elsewhere. Close the sheet to see the latest.'],
};

export const readLast = () => { try { return localStorage.getItem(LAST_KEY); } catch { return null; } };
export const writeLast = (id) => { try { localStorage.setItem(LAST_KEY, id); } catch { /* storage blocked: fine */ } };

export const fmtDate = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })
  .format(new Date(`${iso}T00:00:00Z`));

// Spending money first, then cards and pay-later, then pots and deposits; names A-Z inside a group.
const groupOf = (a) => (['current', 'cash', 'savings'].includes(a.type) ? 0 : isLiability(a) ? 1 : 2);
/** Live, not hidden (plus any ids in `keep`, e.g. the accounts of an entry being edited), sorted. */
export function visibleAccounts(accounts, keep = []) {
  return (accounts ?? []).filter((a) => !a.deletedAt && (!a.hidden || keep.includes(a.id)))
    .sort((x, y) => groupOf(x) - groupOf(y) || String(x.name).localeCompare(String(y.name)));
}

const categoryLabel = (rec, settings) => liveLabel(settings ?? {}, rec.kind, rec.categoryId);

/** "Added £12.50 · Groceries", "Paid £200.00 to Demo Card", "Moved ₹22,000.00 to UK Current". */
export function savedMessage(rec, isRule, accounts, settings) {
  const amount = formatMoney(rec.amount, rec.currency);
  let msg;
  if (rec.kind === 'transfer') {
    const dst = accounts.find((a) => a.id === rec.toAccountId);
    msg = `${dst && isLiability(dst) ? 'Paid' : 'Moved'} ${amount} to ${dst?.name ?? 'account'}`;
  } else {
    msg = `Added ${amount} · ${categoryLabel(rec, settings)}`;
  }
  return isRule ? `${msg}. Repeats ${rec.frequency} from ${fmtDate(rec.startDate)}` : msg;
}

/** Short description of an entry for delete toasts: "£12.50 Groceries", "£200.00 transfer". */
export function entryLabel(rec, settings) {
  const amount = formatMoney(rec.amount, rec.currency);
  return rec.kind === 'transfer' ? `${amount} transfer` : `${amount} ${categoryLabel(rec, settings)}`;
}

/**
 * Tombstone an entry, then offer Undo. An entry that is half of a split bill (splitGroup) first asks
 * whether to delete both halves; Undo restores exactly what was deleted, in one step.
 * Resolves true when something was deleted.
 */
export async function deleteEntryWithUndo(store, entry, opts = {}) {
  const partner = splitPartner(store.state.entries, entry);
  if (!partner) return deleteEntriesWithUndo(store, [entry], opts);
  const choice = await askSplitDelete(entry, partner, store.state.settings);
  if (!choice) return false;
  return deleteEntriesWithUndo(store, choice === 'both' ? [entry, partner] : [entry], opts);
}

/** "Delete both parts?" sheet. Resolves 'both' | 'one' | null (cancelled). */
function askSplitDelete(entry, partner, settings) {
  return new Promise((resolve) => {
    let picked = null;
    const pick = (v) => { picked = v; close(); };
    const content = h('div', { class: 'confirm' },
      h('p', null, `This is half of a split bill. The other half is ${entryLabel(partner, settings)}.`),
      h('p', { class: 'muted' }, 'Delete both to remove the bill completely, or just this one to fix one side.'),
      h('div', { class: 'confirm-actions is-stacked' },
        h('button', { type: 'button', class: 'btn btn-danger', onClick: () => pick('both') }, icon('trash', { size: 18 }), 'Delete both'),
        h('button', { type: 'button', class: 'btn', onClick: () => pick('one') }, `Delete only ${entryLabel(entry, settings)}`),
        // Cancel takes focus: nothing destructive happens on a stray Enter.
        h('button', { type: 'button', class: 'btn', autofocus: true, onClick: () => pick(null) }, 'Cancel')));
    const close = openSheet(content, { title: 'Delete split bill?', onClose: () => resolve(picked) });
  });
}

async function deleteEntriesWithUndo(store, list, { returnTo = null, focusAction = false } = {}) {
  const ids = list.map((e) => e.id);
  try {
    if (ids.length === 1) await store.deleteEntry(ids[0]); else await store.deleteEntries(ids);
  } catch {
    toast('Couldn’t delete. It may already be gone.');
    return false;
  }
  const what = list.length === 1 ? entryLabel(list[0], store.state.settings) : 'both parts of the split bill';
  toast(`Deleted ${what}`, {
    returnTo,
    focusAction,
    action: {
      label: 'Undo',
      onClick: () => (ids.length === 1 ? store.restoreEntry(ids[0]) : store.restoreEntries(ids))
        .then(() => toast('Restored'))
        .catch((e) => toast(e?.message === 'UnknownAccount'
          ? 'Couldn’t restore: its account was deleted.' : 'Couldn’t restore it.')),
    },
  });
  return true;
}

/**
 * After saving a transfer: clear the past settle-by date of any shared account it settled to exactly 0,
 * so a later debt there isn't instantly overdue. Resolves null (nothing cleared) or {restore()} for Undo.
 */
export async function clearSettledSettleBy(store, saved) {
  const ids = settleByToClear(store.state.accounts, store.state.entries, saved, localToday());
  const before = ids.map((id) => [id, store.state.accounts.find((a) => a.id === id)?.settleBy]);
  try {
    for (const id of ids) await store.updateAccount(id, { settleBy: undefined });
  } catch { return null; }
  if (!ids.length) return null;
  return { restore: () => Promise.all(before.map(([id, settleBy]) => store.updateAccount(id, { settleBy }).catch(() => {}))) };
}

export function emptyBody() {
  return h('div', { class: 'sheet-empty' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon('wallet', { size: 28 })),
    h('h3', null, 'Add an account first'),
    h('p', { class: 'muted' }, 'Spending, income and transfers go into an account. Add a bank account, card or cash to start.'),
    h('a', { class: 'btn btn-primary', href: '#/accounts' }, 'Add an account'));
}

let uidN = 0;
export function uid(p) { uidN += 1; return `${p}-${uidN}`; }

/**
 * For a sheet's onClose: if focus fell to <body> because the opener was re-rendered away (a store
 * write rebuilt the page), focus the control with the same id (its name may just have been edited), or in
 * <main> or the module's own navigation the one with the same accessible name, else <main>.
 */
export function refocusOpener(opener) {
  const name = opener && (opener.getAttribute?.('aria-label') || opener.textContent?.trim());
  return () => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const main = document.getElementById('main');
    const shown = (el) => el && el.offsetParent !== null;
    const same = opener?.id && document.getElementById(opener.id);
    const match = shown(same) ? same : name && [...(main?.querySelectorAll('button, a[href]') ?? []), ...document.querySelectorAll('.module-side button, .topbar button')]
      .find((el) => shown(el) && (el.getAttribute('aria-label') || el.textContent.trim()) === name);
    (match ?? main)?.focus({ preventScroll: true });
  };
}

/**
 * After a transfer saved through the Add sheet: if it lands in a pay-later account and covers the
 * earliest unpaid instalment, offer "Mark instalment paid" (with its own Undo). Returns true if offered.
 */
export function offerInstalmentPaid(store, saved) {
  if (!saved || saved.kind !== 'transfer') return false;
  const acc = store.state.accounts.find((a) => a.id === saved.toAccountId && !a.deletedAt);
  if (!acc || acc.type !== 'pay_later') return false;
  const inst = earliestUnpaid(acc, store.state.entries);
  if (!instalmentSettledBy(acc, inst, saved)) return false;
  const what = `${formatMoney(inst.amount, acc.currency)} instalment due ${fmtDate(inst.dueDate)}`;
  const ref = { id: inst.id ?? null, index: acc.instalments.indexOf(inst), dueDate: inst.dueDate, amount: inst.amount };
  toast(`Covers the ${fmtDate(inst.dueDate)} instalment.`, {
    action: {
      label: 'Mark instalment paid',
      onClick: () => markInstalment(store, acc.id, ref, true, saved.id).then((id) => {
        if (!id) { toast('That instalment has changed. Mark it from Accounts.'); return; }
        toast(`Marked the ${what} paid`, {
          action: {
            label: 'Undo',
            onClick: () => markInstalment(store, acc.id, { id }, false)
              .then(() => toast('Instalment unpaid again')).catch(() => toast('Couldn’t undo that.')),
          },
        });
      }).catch(() => toast('Couldn’t mark the instalment paid.')),
    },
  });
  return true;
}

/** Shared error line for small forms: returns {box, show(msg, el?), clear()}. */
export function errorLine(id) {
  const text = h('span');
  const box = h('p', { id, class: 'form-error', 'aria-live': 'polite' }, text);
  let marked = null;
  return {
    box,
    show(msg, el) {
      box.replaceChildren(icon('alert', { size: 18 }), text);
      text.textContent = msg;
      box.classList.add('is-shown');
      marked?.removeAttribute('aria-invalid');
      marked = el ?? null;
      if (el) { el.setAttribute('aria-invalid', 'true'); el.focus(); }
    },
    clear() { box.classList.remove('is-shown'); text.textContent = ''; marked?.removeAttribute('aria-invalid'); marked = null; },
  };
}
