// Account detail sheet (balance, key facts, recent entries, Edit / Hide / Delete), the delete flow and
// "Pay bill". The detail sheet shows store data, so it subscribes and repaints itself while open
// (it holds no form state). Delete never bypasses dependents: store.deleteAccount checks entries and
// rules only, so pots, goals and deposits maturing into the account are checked here too.
import { h, icon, money, openSheet, toast } from './dom.js';
import { accountsViewModel, balanceLabel } from './accounts-vm.js';
import { transactionsViewModel } from './txn-vm.js';
import { accountDependents, ACCOUNT_TYPE_INFO } from './account-form.js';
import { openAccountSheet } from './account-sheet.js';
import { openAddEntry } from './add-entry.js';
import { isLiability, isShared } from '../models.js';
import { settleUpPlan, sharedStatus } from '../split.js';
import { instalmentSettledBy, markInstalment } from './instalments.js';
import { refocusOpener, readLast } from './entry-sheet-parts.js';
import { formatMoney, amountText, today as localToday } from '../format.js';
import { utilBar, duePill, instalments, longDate } from './accounts.js';

const TYPE = Object.fromEntries(ACCOUNT_TYPE_INFO.map((t) => [t.type, t]));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function openAccountDetail(store, accountId) {
  const body = h('div', { class: 'acc-detail' });
  let close = () => {};
  let off = () => {};
  const find = () => store.state.accounts.find((a) => a.id === accountId);

  function paint() {
    const acc = find();
    if (!acc) { close(); return; }
    const today = localToday();
    const vm = accountsViewModel(store.state, today, { showHidden: true });
    const r = vm.groups.flatMap((g) => g.rows).find((x) => x.id === accountId);
    const recent = transactionsViewModel(store.state, { accountId }, today, 5);
    const cur = vm.currency;
    const t = TYPE[acc.type];
    const shared = isShared(acc);
    const plan = shared ? settleUpPlan(acc, r.balance, store.state.accounts, readLast()) : null;
    const abs = isLiability(acc) || shared;
    const canPay = (acc.type === 'credit_card' && r.balance < 0) || (acc.type === 'pay_later' && r.dueAmount);
    const keepFocus = document.activeElement && body.contains(document.activeElement) ? document.activeElement.dataset.key : null;

    body.replaceChildren(...[
      h('div', { class: 'detail-hero' },
        h('p', { class: 'label' }, balanceLabel(acc, r.balance)),
        h('p', { class: ['detail-figure', shared && `dir-${r.direction}`] }, money(abs ? Math.abs(r.balance) : r.balance, r.currency)),
        r.currency !== cur && h('p', { class: 'acc-converted money' }, `≈ ${formatMoney(abs ? Math.abs(r.converted) : r.converted, cur)}`),
        h('p', { class: 'detail-type' }, icon(t.icon, { size: 18 }), `${t.label} in ${acc.currency === 'INR' ? 'rupees' : 'pounds'}`,
          acc.hidden && h('span', { class: 'tag' }, 'Hidden'))),
      r.utilisation != null && utilBar(r),
      r.dueDate && acc.type === 'credit_card' && duePill(r, today),
      canPay && h('button', {
        type: 'button', class: 'btn btn-primary detail-pay', dataset: { key: 'pay' },
        onClick: () => { close(); if (acc.type === 'pay_later') payInstalment(store, acc.id, r.instalments.find((i) => !i.paid)); else payBill(store, acc.id); },
      }, icon('arrow', { size: 18 }), acc.type === 'pay_later' ? `Pay next instalment, ${formatMoney(r.dueAmount, r.currency)}` : `Pay bill, ${formatMoney(r.dueAmount, r.currency)}`),
      shared && r.dueDate && duePill(r, today),
      shared && plan?.blocked && h('p', { class: 'field-help settle-blocked' }, icon('info', { size: 16 }), plan.blocked),
      shared && r.balance !== 0 && !plan?.blocked && h('button', {
        type: 'button', class: 'btn btn-primary detail-pay', dataset: { key: 'settle' },
        onClick: () => { close(); settleUp(store, acc.id); },
      }, icon('transfer', { size: 18 }), r.balance < 0 ? `Settle up, pay ${formatMoney(-r.balance, r.currency)}` : `Settle up, record ${formatMoney(r.balance, r.currency)} paid back`),
      shared && r.balance === 0 && h('p', { class: 'settled-note' }, icon('check', { size: 18 }), 'All settled. Nothing to pay or collect.'),
      r.instalments && instalments(r, store, today, () => close()),
      facts(acc, r, store),
      h('div', { class: 'detail-section' },
        h('h3', null, shared ? 'Recent splits and settle-ups' : 'Recent activity'),
        recent.total === 0
          ? h('p', { class: 'muted' }, 'No entries yet.')
          : h('ul', { class: 'mini-list' }, recent.groups.flatMap((g) => g.rows.map((x) => h('li', { class: 'mini-row' },
            h('span', { class: 'mini-text' }, h('span', { class: 'mini-title' }, x.title), h('span', { class: 'muted' }, `${g.label}${x.kind === 'transfer' ? `, ${x.subtitle}` : ''}`)),
            h('span', { class: ['money', 'mini-amt', `tone-${x.tone}`] }, x.amountDisplay))))),
        recent.total > 0 && h('a', { class: 'btn-link see-all', href: `#/transactions?account=${encodeURIComponent(acc.id)}` },
          `See all ${plural(recent.total, 'entry', 'entries')} in Activity`)),
      h('div', { class: 'detail-actions' },
        h('button', { type: 'button', class: 'btn', dataset: { key: 'edit' }, onClick: () => { close(); openAccountSheet(store, find()); } }, icon('edit', { size: 18 }), 'Edit'),
        h('button', {
          type: 'button', class: 'btn', dataset: { key: 'hide' },
          onClick: () => setHidden(store, acc, !acc.hidden),
        }, icon(acc.hidden ? 'eye' : 'eyeOff', { size: 18 }), acc.hidden ? 'Show in lists' : 'Hide'),
        h('button', { type: 'button', class: 'btn btn-danger-quiet', dataset: { key: 'delete' }, onClick: () => confirmDelete(store, acc, close) },
          icon('trash', { size: 18 }), 'Delete')),
    ].filter(Boolean));
    if (keepFocus) body.querySelector(`[data-key="${keepFocus}"]`)?.focus({ preventScroll: true });
  }

  const acc = find();
  if (!acc) return () => {};
  const refocus = refocusOpener(document.activeElement);
  paint();
  off = store.subscribe(() => paint());
  close = openSheet(body, { title: acc.name, onClose: () => { off(); refocus(); } });
  return close;
}

function facts(acc, r, store) {
  const rows = [];
  const add = (k, v) => rows.push(h('div', { class: 'fact' }, h('dt', null, k), h('dd', null, v)));
  if (r.parentName) add('Part of', r.parentName);
  if (r.rateAPR != null) add('Interest', `${r.rateAPR}% a year`);
  if (acc.maturityDate) add('Matures', longDate(acc.maturityDate));
  if (acc.type === 'deposit') add('Then moves to', acc.maturesToAccountId ? (store.state.accounts.find((a) => a.id === acc.maturesToAccountId)?.name ?? 'An account that was deleted') : 'Not decided yet');
  if (acc.statementDay) add('Statement day', `${acc.statementDay} of each month`);
  if (acc.dueDay) add('Payment due', `${acc.dueDay} of each month`);
  if (acc.type === 'credit_card') add('Credit limit', r.creditLimit ? formatMoney(r.creditLimit, acc.currency) : 'Not set');
  if (acc.type === 'shared') {
    add('Settle by', acc.settleBy ? longDate(acc.settleBy) : 'No date (not shown on Home)');
    add('Owed when added', sharedStatus(acc.openingBalance ?? 0, acc.currency).text);
    add('Counts in net worth', 'Yes. Never counted as money to spend.');
    return h('dl', { class: 'facts' }, rows);
  }
  const owes = acc.type === 'credit_card' || acc.type === 'pay_later';
  add(owes ? 'Owed when added' : 'Opening balance', formatMoney(owes ? -(acc.openingBalance ?? 0) : acc.openingBalance ?? 0, acc.currency));
  return h('dl', { class: 'facts' }, rows);
}

async function setHidden(store, acc, hidden) {
  try {
    await store.updateAccount(acc.id, { hidden });
    toast(hidden ? `${acc.name} is hidden. It still counts in net worth.` : `${acc.name} is back in your lists`);
  } catch { toast('Couldn’t update the account. Try again.'); }
}

/** Delete with every dependent checked first; offers "Hide instead" when anything relies on it. */
export function confirmDelete(store, acc, closeDetail = () => {}) {
  const d = accountDependents(store.state, acc.id);
  const nameOf = (id) => store.state.accounts.find((a) => a.id === id)?.name ?? 'an account';
  const goalName = (id) => store.state.goals.find((g) => g.id === id)?.name ?? 'a goal';
  const reasons = [
    d.entries && `${plural(d.entries, 'entry', 'entries')} in Activity`,
    d.rules && `${plural(d.rules, 'repeating item')} (rent, salary and the like)`,
    d.pots.length && `${plural(d.pots.length, 'pot')} inside it: ${d.pots.map(nameOf).join(', ')}`,
    d.goals.length && `${plural(d.goals.length, 'goal')} counting it: ${d.goals.map(goalName).join(', ')}`,
    d.maturesTo.length && `${plural(d.maturesTo.length, 'deposit')} paying into it at maturity: ${d.maturesTo.map(nameOf).join(', ')}`,
  ].filter(Boolean);

  let close = () => {};
  if (reasons.length) {
    const content = h('div', { class: 'confirm' },
      h('p', null, `${acc.name} can’t be deleted because these depend on it:`),
      h('ul', { class: 'reasons' }, reasons.map((x) => h('li', null, x))),
      h('p', { class: 'muted' }, 'Hide it instead: its history stays and it still counts in net worth, but it leaves your lists and pickers.'),
      h('div', { class: 'confirm-actions' },
        h('button', { type: 'button', class: 'btn', onClick: () => close() }, 'Cancel'),
        acc.hidden
          ? null
          : h('button', {
            type: 'button', class: 'btn btn-primary', autofocus: true,
            onClick: async () => { close(); await setHidden(store, acc, true); },
          }, icon('eyeOff', { size: 18 }), 'Hide instead')));
    close = openSheet(content, { title: `Can’t delete ${acc.name}` });
    return close;
  }
  const content = h('div', { class: 'confirm' },
    h('p', null, `${acc.name} has no entries, so nothing else changes. You can undo straight after.`),
    h('div', { class: 'confirm-actions' },
      h('button', { type: 'button', class: 'btn', autofocus: true, onClick: () => close() }, 'Cancel'),
      h('button', {
        type: 'button', class: 'btn btn-danger',
        onClick: async () => {
          close();
          try {
            await store.deleteAccount(acc.id);
          } catch (e) {
            const linked = { AccountHasPots: 'pots', AccountHasGoals: 'goals', AccountHasDeposits: 'deposits that mature into it' }[e?.message];
            toast(e?.message === 'AccountHasEntries' || e?.message === 'AccountHasRules'
              ? `${acc.name} now has entries. Hide it instead.`
              : linked ? `${acc.name} has ${linked} linked to it. Move or delete those first.` : 'Couldn’t delete the account. Try again.');
            return;
          }
          closeDetail();
          toast(`Deleted ${acc.name}`, {
            action: {
              label: 'Undo',
              onClick: () => store.restoreAccount(acc.id).then(() => toast(`Restored ${acc.name}`)).catch(() => toast('Couldn’t restore it.')),
            },
          });
        },
      }, icon('trash', { size: 18 }), 'Delete account')));
  close = openSheet(content, { title: `Delete ${acc.name}?` });
  return close;
}

/**
 * Settle up a shared account: the Add sheet as a transfer, prefilled with the whole balance. You owe
 * (negative): from your account into the shared one. They owe you (positive): from the shared account
 * into yours (they paid you back).
 */
export function settleUp(store, accountId) {
  const vm = accountsViewModel(store.state, localToday(), { showHidden: true });
  const r = vm.groups.flatMap((g) => g.rows).find((x) => x.id === accountId);
  const acc = store.state.accounts.find((a) => a.id === accountId);
  // settleUpPlan picks a visible spendable account in the same currency; with none it is blocked and
  // nothing is prefilled (an amount in the wrong currency would be wrong).
  const p = acc && r ? settleUpPlan(acc, r.balance, store.state.accounts, readLast()) : null;
  if (!p || p.blocked) return openAddEntry(store, { kind: 'transfer', toAccountId: accountId });
  return openAddEntry(store, { kind: p.kind, accountId: p.accountId, toAccountId: p.toAccountId, amountText: amountText(p.amount), note: p.note });
}

/** Open the Add sheet as a transfer into a card / pay-later account, prefilled with what's due. */
export function payBill(store, accountId) {
  const vm = accountsViewModel(store.state, localToday(), { showHidden: true });
  const r = vm.groups.flatMap((g) => g.rows).find((x) => x.id === accountId);
  const owed = r ? (r.dueAmount ?? Math.max(0, -r.balance)) : 0;
  // Pay-later is paid one instalment at a time: go to the next one, with its repayment account chosen.
  const next = r?.instalments?.find((i) => !i.paid);
  if (next) return payInstalment(store, accountId, next);
  return openAddEntry(store, { kind: 'transfer', toAccountId: accountId, amountText: owed > 0 ? amountText(owed) : '' });
}

/**
 * Pay one pay-later instalment. Once the transfer is saved the instalment is marked paid, but only
 * if that payment settles it (instalmentSettledBy); otherwise it stays unpaid and a toast says so.
 */
export function payInstalment(store, accountId, inst) {
  if (!inst) return payBill(store, accountId);
  const acc0 = store.state.accounts.find((a) => a.id === accountId);
  const ref = { id: inst.id ?? null, index: inst.index, dueDate: inst.dueDate, amount: inst.amount };
  let markedId = null;
  return openAddEntry(store, {
    kind: 'transfer', toAccountId: accountId, accountId: inst.payFromId, amountText: amountText(inst.amount),
    note: `Instalment due ${longDate(inst.dueDate)}`,
    onSaved: (saved) => {
      const acc = store.state.accounts.find((a) => a.id === accountId) ?? acc0;
      if (!instalmentSettledBy(acc, inst, saved)) {
        toast(`Saved. The ${formatMoney(inst.amount, acc.currency)} instalment is still unpaid — the payment doesn’t cover it.`);
        return;
      }
      markInstalment(store, accountId, ref, true, saved.id)
        .then((id) => { markedId = id; })
        .catch(() => toast('Payment saved, but the instalment couldn’t be marked paid.'));
    },
    onUndone: () => {
      if (!markedId) return undefined;
      return markInstalment(store, accountId, { id: markedId }, false)
        .catch(() => toast('Couldn’t mark the instalment unpaid again.'));
    },
  });
}
