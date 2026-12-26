// Add / edit account sheet. Pure validation lives in account-form.js; this file is DOM only and keeps
// all form state in the sheet's closure (store notifications re-render <main>, never this sheet).
// Adding: pick a type first (icon + one line), then only that type's fields. Editing: fields only.
import { h, icon, chips, openSheet, toast } from './dom.js';
import { instalmentLive, instalmentPaid, entriesAsOf } from '../ledger.js';
import { accountFromForm, editPatch, accountDependents, maturesToOptions, ACCOUNT_TYPE_INFO, NAME_MAX } from './account-form.js';
import { addMonths, amountText, parseAmount, formatMoney, symbolMismatch, today as localToday } from '../format.js';
import { uid, refocusOpener } from './entry-sheet-parts.js';

const CURRENCY_OPTS = [
  { value: 'GBP', label: 'Pounds', icon: '£', ariaLabel: 'Pounds, GBP' },
  { value: 'INR', label: 'Rupees', icon: '₹', ariaLabel: 'Rupees, INR' },
];
const POT_PARENTS = ['current', 'savings', 'cash']; // pots live inside everyday money
const live = (xs) => (xs ?? []).filter((r) => r && !r.deletedAt);
const byName = (a, b) => String(a.name).localeCompare(String(b.name));

/** Open the account sheet. existing = account to edit (omit to add). Returns close(). */
export function openAccountSheet(store, existing = null, opts = {}) {
  let close = () => {};
  const body = h('div', { class: 'account-sheet' });
  const title = existing ? `Edit ${existing.name}` : 'Add account';
  if (existing) body.append(accountForm(store, existing, existing.type, () => close(), null));
  else {
    const showPicker = (focusType) => {
      body.replaceChildren(typePicker(showForm, focusType));
      requestAnimationFrame(() => (body.querySelector(`[data-type="${focusType}"]`) ?? body.querySelector('.type-option'))?.focus());
    };
    const showForm = (type) => {
      body.replaceChildren(accountForm(store, null, type, () => close(), () => showPicker(type)));
      requestAnimationFrame(() => body.querySelector('[autofocus]')?.focus());
    };
    body.replaceChildren(typePicker(showForm));
  }
  const refocus = refocusOpener(opts.opener ?? document.activeElement);
  close = openSheet(body, { title, onClose: () => { refocus(); opts.onClose?.(); } });
  return close;
}

function typePicker(onPick, current) {
  return h('div', { class: 'type-picker' },
    h('p', { class: 'field-help type-lede' }, 'What kind of account is it?'),
    h('ul', { class: 'type-list' }, ACCOUNT_TYPE_INFO.map((t) => h('li', null,
      h('button', {
        type: 'button', class: ['type-option', t.type === current && 'is-current'], dataset: { type: t.type },
        autofocus: t.type === (current ?? 'current'),
        onClick: () => onPick(t.type),
      },
      h('span', { class: 'type-icon', 'aria-hidden': 'true' }, icon(t.icon, { size: 22 })),
      h('span', { class: 'type-text' }, h('span', { class: 'type-label' }, t.label), h('span', { class: 'type-desc' }, t.description)),
      icon('chevron', { size: 20 }))))));
}

function accountForm(store, existing0, type, close, back) {
  // Paid state is derived (a deleted or reduced paying transfer makes an instalment owed again), as of
  // today like the Accounts list. Rows show the effective state; a row whose paying entry is still live
  // keeps its link on save (so editing that entry back up re-pays it), and accountFromForm moves the
  // opening balance by the change in the EFFECTIVE unpaid total (isPaid).
  const asOf = entriesAsOf(store.state.entries, localToday());
  const isPaid = (i) => instalmentPaid(existing0, i, asOf);
  const liveIds = new Set(store.state.entries.filter((e) => !e.deletedAt).map((e) => e.id));
  // Instalments of a deleted purchase are gone as far as this form is concerned.
  const existing = existing0?.instalments
    ? { ...existing0, instalments: existing0.instalments.filter((i) => instalmentLive(existing0, i, store.state.entries)) }
    : existing0;
  const info = ACCOUNT_TYPE_INFO.find((t) => t.type === type);
  const editing = !!existing;
  const hasEntries = editing && accountDependents(store.state, existing.id).entries > 0;
  const s = {
    currency: existing?.currency ?? store.state.settings.displayCurrency ?? 'GBP',
    instalments: existing?.instalments?.length
      ? existing.instalments.map((i) => ({
        id: i.id, dueDate: i.dueDate, amountText: amountText(i.amount), paid: isPaid(i), key: uid('inst'),
        paidBy: i.paidBy, payFromId: i.payFromId, entryId: i.entryId, linked: !!(i.paid && i.paidBy && liveIds.has(i.paidBy)),
      }))
      : [{ dueDate: addMonths(localToday(), 1), amountText: '', paid: false, key: uid('inst') }],
  };
  let saving = false;
  const ids = { err: uid('acc-err') };
  const fields = {}; // field name -> element (for aria-invalid + focus)

  // A labelled field. `wrap` (optional) is what gets shown, e.g. the control inside a £/% affix.
  const field = (name, labelText, control, help, optional = false, wrap = control) => {
    const id = control.id || (control.id = uid(`acc-${name}`));
    control.setAttribute('aria-describedby', [help && `${id}-help`, ids.err].filter(Boolean).join(' '));
    fields[name] = control;
    return h('div', { class: 'field' },
      h('label', { class: 'field-label', for: id }, labelText, optional && h('span', { class: 'optional' }, ' (optional)')),
      wrap,
      help && h('p', { id: `${id}-help`, class: 'field-help' }, help));
  };
  const textInput = (props) => h('input', { class: 'input', type: 'text', autocomplete: 'off', ...props, onInput: () => clearError() });
  const moneyInput = (value) => textInput({ class: 'input money', inputmode: 'decimal', placeholder: '0.00', value: value ?? '' });

  // ---- head: type + change
  const head = h('div', { class: 'acc-type-head' },
    h('span', { class: 'type-icon', 'aria-hidden': 'true' }, icon(info.icon, { size: 22 })),
    h('span', { class: 'type-text' }, h('span', { class: 'type-label' }, info.label), h('span', { class: 'type-desc' }, info.description)),
    back && h('button', { type: 'button', class: 'btn-link', onClick: back }, 'Change type'));

  // ---- name, currency
  const nameInput = textInput({ maxlength: NAME_MAX, value: existing?.name ?? '', autofocus: true, placeholder: namePlaceholder(type), enterkeyhint: 'next' });
  const curLabelId = uid('acc-cur');
  const curGroup = chips({
    labelledby: curLabelId, value: s.currency, options: CURRENCY_OPTS, className: 'cur-chips',
    onChange: (v) => { s.currency = v; clearError(); paintParents(); paintOpeningSym(); },
  });
  fields.currency = curGroup;
  curGroup.setAttribute('aria-describedby', ids.err);
  // Once an account has entries its currency is fixed: show it as plain text, not a choice.
  // (accountFromForm enforces the same rule.)
  const curBlock = h('div', { class: 'field' },
    h('p', { id: curLabelId, class: 'field-label' }, 'Currency'),
    hasEntries
      ? h('p', { class: 'locked-value', 'aria-describedby': `${curLabelId}-help` }, icon('lock', { size: 16 }),
        s.currency === 'INR' ? 'Rupees (INR)' : 'Pounds (GBP)')
      : curGroup,
    hasEntries && h('p', { id: `${curLabelId}-help`, class: 'field-help' }, 'Currency can’t change once an account has entries. Add a new account for the other currency.'));

  // ---- opening balance
  const openingValue = !existing ? '' : type === 'credit_card'
    ? amountText(-(existing.openingBalance ?? 0)) : amountText(existing.openingBalance ?? 0);
  const openingInput = moneyInput(existing ? openingValue : '');
  const openingSym = h('span', { class: 'input-sym', 'aria-hidden': 'true' });
  const curSym = () => (s.currency === 'INR' ? '₹' : '£');
  const instSyms = new Set(); // currency affixes on instalment amounts, kept in step with the currency
  const paintOpeningSym = () => {
    openingSym.textContent = curSym();
    for (const el of instSyms) el.textContent = curSym();
  };
  const openingLabel = type === 'credit_card'
    ? (editing ? 'Amount owed when added' : 'Amount currently owed')
    : type === 'shared' ? (editing ? 'Amount owed when added' : 'Amount owed today')
      : (editing ? 'Opening balance' : 'Balance today');
  const openingHelp = editing
    ? 'The balance before the entries recorded in Cashflow. Change it only to correct a mistake.'
    : type === 'credit_card' ? 'Leave blank if you owe nothing right now.'
      : type === 'shared' ? 'What your Splitwise (or similar) balance says right now. Leave blank if you’re all settled.'
        : 'Leave blank to start at zero.';
  const openingField = field('opening', openingLabel, openingInput, openingHelp, false,
    h('div', { class: 'input-affix' }, openingSym, openingInput));

  // ---- shared: who owes whom (the amount is always typed positive)
  let directionGroup = null;
  if (type === 'shared') {
    s.direction = (existing?.openingBalance ?? 0) < 0 ? 'owe' : 'owed';
    const dirLabelId = uid('acc-dir');
    directionGroup = chips({
      labelledby: dirLabelId, value: s.direction, className: 'seg-track dir-seg',
      options: [{ value: 'owed', label: 'They owe me' }, { value: 'owe', label: 'I owe them' }],
      onChange: (v) => { s.direction = v; clearError(); },
    });
    directionGroup.setAttribute('aria-describedby', ids.err);
    fields.direction = directionGroup;
  }
  const directionBlock = directionGroup && h('div', { class: 'field' },
    h('p', { id: directionGroup.getAttribute('aria-labelledby'), class: 'field-label' }, editing ? 'When added' : 'Right now'), directionGroup);

  // ---- type specific
  const extra = [];
  let settleBy = null;
  if (type === 'shared') {
    settleBy = h('input', { class: 'input', type: 'date', value: existing?.settleBy ?? '', onInput: () => clearError() });
    extra.push(field('settleBy', 'Settle by', settleBy,
      'If you owe money and set a date, it shows on Home under What I owe and comes off safe to spend on that date.', true));
    extra.push(h('div', { class: 'shared-explainer' },
      h('p', { class: 'field-help' }, 'How to record splits:'),
      h('ul', { class: 'field-help explainer-list' },
        h('li', null, 'You paid the whole bill: add it as spending and turn on Split this bill.'),
        h('li', null, 'Someone else paid: add your share as spending paid from this account.'),
        h('li', null, 'Settling up: use Settle up on this account, or a transfer to or from it.'))));
  }
  if (type === 'savings' || type === 'deposit') {
    const rate = textInput({ class: 'input money', inputmode: 'decimal', placeholder: type === 'deposit' ? '7.10' : '4.25', value: existing?.rateAPR ?? '' });
    extra.push(field('rate', 'Interest rate, % a year', rate, null, type === 'savings',
      h('div', { class: 'input-affix is-suffix' }, rate, h('span', { class: 'input-sym', 'aria-hidden': 'true' }, '%'))));
  }
  let parentSelect = null;
  if (type === 'pot') {
    parentSelect = h('select', { class: 'input', onChange: () => clearError() });
    extra.push(field('parent', 'Part of', parentSelect, 'Pots sit inside an account in the same currency.'));
  }
  let maturity = null; let maturesTo = null;
  if (type === 'deposit') {
    maturity = h('input', { class: 'input', type: 'date', value: existing?.maturityDate ?? '', onInput: () => clearError() });
    extra.push(field('maturityDate', 'Matures on', maturity));
    maturesTo = h('select', { class: 'input', onChange: () => clearError() },
      h('option', { value: '' }, 'Not decided yet'),
      maturesToOptions(store.state.accounts, existing)
        .map((a) => h('option', { value: a.id, selected: a.id === existing?.maturesToAccountId }, `${a.name} (${a.currency})`)));
    extra.push(field('maturesTo', 'When it matures, move the money to', maturesTo, 'The forecast shows the money arriving on the maturity date.', true));
  }
  let statementDay = null; let dueDay = null; let limit = null;
  if (type === 'credit_card') {
    const dayInput = (v) => textInput({ inputmode: 'numeric', class: 'input day-input', placeholder: '1–28', maxlength: 2, value: v ?? '' });
    statementDay = dayInput(existing?.statementDay);
    dueDay = dayInput(existing?.dueDay);
    extra.push(h('div', { class: 'field-pair' },
      field('statementDay', 'Statement day', statementDay),
      field('dueDay', 'Payment due day', dueDay)));
    extra.push(h('p', { class: 'field-help pair-help' }, 'Days of the month, 1 to 28. The whole balance is treated as due on the next due day.'));
    limit = moneyInput(existing?.creditLimit != null ? amountText(existing.creditLimit) : '');
    extra.push(field('creditLimit', 'Credit limit', limit, 'Shows how much of the limit you’re using.', true));
  }
  const instBlock = type === 'pay_later' ? instalmentsEditor() : null;

  let hiddenBox = null;
  if (editing) {
    hiddenBox = h('input', { type: 'checkbox', class: 'switch', checked: !!existing.hidden });
    extra.push(h('label', { class: 'switch-row' }, hiddenBox,
      h('span', null, h('span', { class: 'switch-label' }, 'Hide this account'),
        h('span', { class: 'field-help' }, 'Keeps its history and still counts in net worth, but leaves lists and pickers.'))));
  }

  // ---- error + save
  const errText = h('span');
  const errBox = h('p', { id: ids.err, class: 'form-error', 'aria-live': 'polite' }, errText);
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, editing ? 'Save changes' : 'Add account');

  const form = h('form', { class: 'entry-form account-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    head,
    field('name', 'Name', nameInput),
    curBlock,
    directionBlock,
    type !== 'pay_later' && openingField,
    instBlock,
    extra,
    h('div', { class: 'form-foot' }, errBox, saveBtn));

  function paintParents() {
    if (!parentSelect) return;
    const options = live(store.state.accounts)
      .filter((a) => POT_PARENTS.includes(a.type) && a.id !== existing?.id && a.currency === s.currency).sort(byName);
    const chosen = parentSelect.value || existing?.parentId || '';
    parentSelect.replaceChildren(
      h('option', { value: '' }, options.length ? 'Choose an account' : `No ${s.currency === 'INR' ? 'rupee' : 'pound'} accounts yet`),
      ...options.map((a) => h('option', { value: a.id, selected: a.id === chosen }, a.name)));
  }

  // ---------------------------------------------------------------- pay-later instalments
  function instalmentsEditor() {
    const list = h('ol', { class: 'inst-edit-list' });
    const totalEl = h('p', { class: 'field-help money' });
    const addBtn = h('button', { type: 'button', class: 'btn inst-add', onClick: addRow }, icon('plus', { size: 18 }), 'Add instalment');
    const labelId = uid('acc-inst');
    const block = h('div', { class: 'field', role: 'group', 'aria-labelledby': labelId },
      h('p', { id: labelId, class: 'field-label' }, 'Instalments'),
      h('p', { class: 'field-help' }, 'One row per payment. What you still owe is the total of the unpaid rows.'),
      list, addBtn, totalEl);
    fields.instalments = addBtn;

    function paintTotal() {
      let sum = 0; let ok = true; let wrong = null;
      for (const r of s.instalments) {
        if (r.paid) continue;
        // Same rules as accountFromForm, so "1,200.00" counts and anything it rejects is flagged.
        wrong = wrong ?? symbolMismatch(r.amountText, s.currency);
        try { sum += parseAmount(r.amountText); } catch { ok = false; }
      }
      totalEl.textContent = wrong ?? (ok && sum > 0
        ? `Still to pay: ${formatMoney(sum, s.currency)}`
        : 'Still to pay: enter each amount to see the total.');
    }
    function paintRows(focusKey) {
      for (const k of Object.keys(fields)) if (k.startsWith('instalment-')) delete fields[k];
      instSyms.clear();
      list.replaceChildren(...s.instalments.map((r, i) => {
        const n = i + 1;
        const date = h('input', {
          class: 'input', type: 'date', value: r.dueDate, 'aria-label': `Instalment ${n} due date`, disabled: r.paid,
          onInput: () => { r.dueDate = date.value; clearError(); },
        });
        const amt = h('input', {
          class: 'input money', type: 'text', inputmode: 'decimal', placeholder: '0.00', value: r.amountText, autocomplete: 'off',
          'aria-label': `Instalment ${n} amount`, disabled: r.paid,
          onInput: () => { r.amountText = amt.value; clearError(); paintTotal(); },
        });
        for (const el of [date, amt]) el.setAttribute('aria-describedby', ids.err);
        const sym = h('span', { class: 'input-sym', 'aria-hidden': 'true' }, curSym());
        instSyms.add(sym);
        fields[`instalment-${i}-date`] = date;
        fields[`instalment-${i}-amount`] = amt;
        const remove = r.paid
          ? h('span', { class: 'paid-tag' }, icon('check', { size: 16 }), 'Paid')
          : h('button', {
            type: 'button', class: 'icon-btn', 'aria-label': `Remove instalment ${n}`,
            disabled: s.instalments.filter((x) => !x.paid).length <= 1 && s.instalments.length <= 1,
            onClick: () => removeRow(r.key),
          }, icon('trash', { size: 20 }));
        const li = h('li', { class: ['inst-edit', r.paid && 'is-paid'], dataset: { key: r.key } },
          h('span', { class: 'inst-n', 'aria-hidden': 'true' }, String(n)), date,
          h('div', { class: 'input-affix' }, sym, amt), remove);
        if (r.key === focusKey) requestAnimationFrame(() => date.focus());
        return li;
      }));
      paintTotal();
    }
    function addRow() {
      const last = s.instalments[s.instalments.length - 1];
      const next = { dueDate: last?.dueDate ? addMonths(last.dueDate, 1) : addMonths(localToday(), 1), amountText: last?.amountText ?? '', paid: false, key: uid('inst') };
      s.instalments.push(next);
      clearError();
      paintRows(next.key);
    }
    function removeRow(key) {
      const i = s.instalments.findIndex((r) => r.key === key);
      s.instalments.splice(i, 1);
      clearError();
      paintRows();
      const rows = list.querySelectorAll('li');
      (rows[Math.min(i, rows.length - 1)]?.querySelector('input:not([disabled])') ?? addBtn).focus();
    }
    paintRows();
    return block;
  }

  // ---------------------------------------------------------------- errors
  function clearError() {
    errText.textContent = '';
    errBox.classList.remove('is-shown');
    for (const el of Object.values(fields)) el.removeAttribute?.('aria-invalid');
  }
  function showError(message, name) {
    clearError();
    errBox.replaceChildren(icon('alert', { size: 18 }), errText);
    errText.textContent = message;
    errBox.classList.add('is-shown');
    const el = fields[name];
    if (!el) return;
    el.setAttribute('aria-invalid', 'true');
    if (el.focusChoice) el.focusChoice(); else el.focus();
    el.scrollIntoView?.({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  // ---------------------------------------------------------------- save
  const collect = () => ({
    type, name: nameInput.value, currency: s.currency, openingText: openingInput.value,
    rateText: fields.rate?.value, creditLimitText: limit?.value, statementDay: statementDay?.value, dueDay: dueDay?.value,
    maturityDate: maturity?.value, maturesToAccountId: maturesTo?.value, parentId: parentSelect?.value,
    instalments: s.instalments.map(({ id, dueDate, amountText: t, paid, paidBy, payFromId, entryId, linked }) => ({ id, dueDate, amountText: t, paid: paid || !!linked, paidBy, payFromId, entryId })),
    hidden: hiddenBox ? hiddenBox.checked : false,
    direction: s.direction, settleBy: settleBy?.value,
  });

  async function save() {
    if (saving) return;
    let rec;
    try {
      rec = accountFromForm(collect(), existing, { accounts: store.state.accounts, hasEntries, isPaid: existing?.type === 'pay_later' ? isPaid : undefined });
    } catch (e) { showError(e.message, e.field); return; }
    saving = true;
    saveBtn.setAttribute('aria-disabled', 'true');
    try {
      if (editing) await store.updateAccount(existing.id, editPatch(rec));
      else await store.addAccount(rec);
    } catch (e) {
      saving = false;
      saveBtn.removeAttribute('aria-disabled');
      const msg = e?.message === 'NotFound' ? 'This account was deleted elsewhere.' : 'Couldn’t save. Your details are still here; try again.';
      if (form.isConnected) showError(msg); else toast(`Not saved: ${msg}`);
      return;
    }
    close();
    toast(editing ? `Saved ${rec.name}` : `Added ${rec.name}`);
  }

  paintParents(); paintOpeningSym();
  return form;
}

function namePlaceholder(type) {
  return {
    current: 'e.g. Everyday current', savings: 'e.g. Rainy day savings', pot: 'e.g. Holiday pot', deposit: 'e.g. Fixed deposit',
    credit_card: 'e.g. Travel card', pay_later: 'e.g. Laptop plan', cash: 'e.g. Wallet', shared: 'e.g. Flat share',
  }[type] ?? '';
}
