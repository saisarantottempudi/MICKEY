// Add sheet (spend / income / transfer, optionally repeating) and the #/add route.
// Pure validation lives in entry-form.js; this file is DOM only. All form state lives in the sheet's
// closure, so a store notification (which re-renders <main> only) never touches what is being typed.
import { h, icon, chips, openSheet, toast } from './dom.js';
import { render as renderHome } from './home.js';
import { openAfford } from './afford.js';
import { entryFromForm, ruleFromForm, rankCategories, KINDS, defaultAccountId } from './entry-form.js';
import { isLiability, isShared } from '../models.js';
import { splitFromForm } from '../split.js';
import { createSplitPanel, sharedFlowHelp, splitSavedToast } from './split-panel.js';
import { categoriesFor, findCategory } from '../categories.js';
import { amountOrNull, addDays, addMonths, amountText, formatMoney, today as localToday } from '../format.js';
import { amountEchoFor } from './amount-echo.js';
import { receivedField } from './received-field.js';
import { PART_OPTIONS, payFromAccounts, planFromForm } from './pay-plan.js';
import {
  SYMBOL, STORE_ERRORS, readLast, writeLast, fmtDate, visibleAccounts, savedMessage, deleteEntryWithUndo, emptyBody, uid,
  offerInstalmentPaid, clearSettledSettleBy,
} from './entry-sheet-parts.js';

export { entryFromForm, ruleFromForm } from './entry-form.js';

const TOP_CATEGORIES = 8;
const REPEAT_OPTIONS = [
  { value: 'never', label: 'Never' }, { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' },
];
// Fields an entry may or may not carry; an edit clears the ones the new kind doesn't set.
const ENTRY_OPTIONAL = ['toAccountId', 'toAmount', 'rate', 'categoryId', 'note'];

const totalOf = (t, currency) => amountOrNull(t, currency); // preview: same symbol rule as saving

// ---------------------------------------------------------------- route
let routeClose = null; // close() of the sheet the route opened
let leaving = false;   // closed by the user; going back, don't reopen on a re-render meanwhile
const onAddRoute = (hash) => /^#\/?add(?:[/?]|$)/.test(hash ?? '');

/** #/add: Home underneath, the Add sheet on top. `#/add?mode=afford` opens Can I afford instead. */
export function render(ctx) {
  const view = renderHome(ctx);
  if (!routeClose && !leaving) {
    const onClose = () => {
      routeClose = null;
      if (!onAddRoute(location.hash)) return; // closed by a route change (Back, a link)
      leaving = true;
      const stop = () => { leaving = false; };
      window.addEventListener('hashchange', stop, { once: true });
      if (ctx.previous && !onAddRoute(ctx.previous)) history.back();
      else location.replace('#/home');
      // Never strand the user on an empty #/add if Back had nowhere to go.
      setTimeout(() => { if (leaving && onAddRoute(location.hash)) location.replace('#/home'); }, 400);
    };
    routeClose = /[?&]mode=afford\b/.test(location.hash)
      ? openAfford(ctx.store, { onClose })
      : openAddEntry(ctx.store, {}, { onClose });
  }
  return view;
}

// ---------------------------------------------------------------- sheet
/**
 * Open the Add sheet. preset: {kind?, accountId?, toAccountId?, categoryId?, date?, amountText?, note?,
 *   onSaved?(record), editEntry?}.
 * - amountText pre-fills the amount (e.g. amountText(minor) from format.js for "Pay bill").
 * - onSaved runs with the stored entry or rule after a successful save; onUndone(record) after its Undo.
 * - editEntry: edit that entry instead of adding one. The sheet is pre-filled, Repeats is hidden,
 *   Save calls store.updateEntry (a transfer stays one record) and a Delete button is shown.
 * opts.onClose runs after the sheet closes (any reason). Returns close().
 */
export function openAddEntry(store, preset = {}, opts = {}) {
  const edit = preset.editEntry ?? null;
  // Hidden accounts stay out of the pickers, except the ones this sheet was opened for.
  const keep = edit ? [edit.accountId, edit.toAccountId] : [preset.accountId, preset.toAccountId];
  const accounts = visibleAccounts(store.state.accounts, keep.filter(Boolean));
  const title = edit ? 'Edit entry' : 'Add';
  if (!accounts.length) return openSheet(emptyBody(), { title, onClose: opts.onClose });
  if (edit) {
    preset = {
      kind: edit.kind, accountId: edit.accountId, toAccountId: edit.toAccountId, categoryId: edit.categoryId,
      date: edit.date, amountText: amountText(edit.amount), note: edit.note, onSaved: preset.onSaved, onUndone: preset.onUndone, editEntry: edit,
    };
  }

  let today = localToday();
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const pick = (...ids) => ids.find((id) => id && byId.has(id)) ?? null;
  const s = {
    kind: KINDS.includes(preset.kind) ? preset.kind : 'spend',
    accountId: edit ? pick(edit.accountId) : pick(preset.accountId) ?? defaultAccountId(accounts, readLast()),
    toAccountId: pick(preset.toAccountId),
    category: { spend: null, income: null },
    date: preset.date ?? today,
    day: preset.date ? null : 'today', // 'today' | 'yesterday' as chosen; null: a date of its own
    repeat: 'never',
    parts: 1,
    payFromId: null,
    firstDate: null, // null: a month after the purchase
  };
  // "Pay bill" into a card that was also the last-used account: pay from spending money instead.
  if (s.toAccountId && s.accountId === s.toAccountId) {
    s.accountId = accounts.find((a) => a.id !== s.toAccountId && !isLiability(a))?.id ?? null;
  }
  const sharedAccounts = accounts.filter(isShared);
  if (preset.categoryId) s.category[s.kind === 'income' ? 'income' : 'spend'] = preset.categoryId;
  let saving = false;
  let close = () => {};

  const ids = {
    err: uid('add-err'), amount: uid('add-amt'), recv: uid('add-recv'), date: uid('add-date'), end: uid('add-end'), note: uid('add-note'),
  };
  const describe = (el) => el.setAttribute('aria-describedby', ids.err);

  // ---- type
  const kindGroup = chips({
    label: 'Type', value: s.kind, className: 'seg-track seg-3',
    options: KINDS.map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) })),
    onChange: (k) => { s.kind = k; clearError(); paintKind(); },
  });

  // ---- amount
  const sym = h('span', { class: 'amount-sym', 'aria-hidden': 'true' });
  const curChip = h('span', { class: 'currency-chip' });
  const amountInput = h('input', {
    id: ids.amount, class: 'amount-input', type: 'text', inputmode: 'decimal', autocomplete: 'off',
    enterkeyhint: 'done', placeholder: '0.00', autofocus: true, 'aria-label': 'Amount',
    onInput: () => { clearError(); paintReceived(); paintSplit(); paintPlan(); },
  });
  describe(amountInput);
  if (preset.amountText) amountInput.value = preset.amountText;
  const amountRow = h('div', { class: 'amount-row', onClick: (e) => { if (e.target !== amountInput) amountInput.focus(); } },
    sym, amountInput, curChip);
  const amountEchoEl = amountEchoFor(amountInput, () => byId.get(s.accountId)?.currency ?? 'GBP');

  // ---- accounts
  const accountOpts = accounts.map((a) => ({
    value: a.id, label: a.name, icon: SYMBOL[a.currency] ?? a.currency,
    ariaLabel: `${a.name}, ${a.currency}${isLiability(a) ? ', card' : ''}`,
  }));
  const fromLabelId = uid('add-from');
  const toLabelId = uid('add-to');
  const fromLabel = h('p', { id: fromLabelId, class: 'field-label' });
  const fromGroup = chips({
    labelledby: fromLabelId, value: s.accountId, options: accountOpts, className: 'chip-scroll',
    onChange: (id) => {
      s.accountId = id;
      if (s.toAccountId === id) { s.toAccountId = null; toGroup.set(null); }
      clearError(); paintCurrency(); paintReceived(); paintBill(); paintSplit(); paintSharedHelp(); paintPlan(); paintRepeatVisibility(); amountEchoEl.update();
      requestAnimationFrame(() => toGroup.reveal());
    },
  });
  describe(fromGroup);
  const billTag = h('span', { class: 'bill-tag' }, 'Pay bill');
  const toGroup = chips({
    labelledby: toLabelId, value: s.toAccountId, options: accountOpts, className: 'chip-scroll',
    onChange: (id) => { s.toAccountId = id; clearError(); paintReceived(); paintBill(); paintSharedHelp(); },
  });
  describe(toGroup);
  const toBlock = h('div', { class: 'field' },
    h('p', { id: toLabelId, class: 'field-label' }, 'To', billTag), toGroup);

  // ---- amount received (cross-currency transfers)
  const recv = receivedField({
    id: ids.recv, store, amountInput, initial: edit?.toAmount ?? null, onInput: () => clearError(),
    src: () => byId.get(s.accountId), dst: () => byId.get(s.toAccountId), isTransfer: () => s.kind === 'transfer',
  });
  const recvInput = recv.input;
  describe(recvInput);

  // ---- category
  const catLabelId = uid('add-cat');
  const catHolder = h('div');
  const catBlock = h('div', { class: 'field' }, h('p', { id: catLabelId, class: 'field-label' }, 'Category'), catHolder);

  // ---- date
  const dateInput = h('input', {
    id: ids.date, class: 'input', type: 'date', value: s.date,
    onInput: () => { s.date = dateInput.value; s.day = null; dayGroup.set(dayValue()); clearError(); paintRepeatHelp(); paintPlan(); },
  });
  describe(dateInput);
  const dayValue = () => (s.date === today ? 'today' : s.date === addDays(today, -1) ? 'yesterday' : null);
  const dayGroup = chips({
    label: 'Quick dates', value: dayValue(), className: 'day-chips',
    options: [{ value: 'today', label: 'Today' }, { value: 'yesterday', label: 'Yesterday' }],
    onChange: (v) => { s.day = v; today = localToday(); setDay(); clearError(); },
  });
  function setDay() {
    if (s.day) { s.date = s.day === 'yesterday' ? addDays(today, -1) : today; dateInput.value = s.date; }
    dayGroup.set(dayValue());
    paintRepeatHelp();
    paintPlan();
  }
  /** Before saving: Today and Yesterday mean what they mean now, if midnight passed with the sheet open. */
  function catchUp() {
    if (localToday() === today) return;
    today = localToday();
    setDay();
  }
  const dateBlock = h('div', { class: 'field' },
    h('label', { class: 'field-label', for: ids.date }, 'Date'),
    h('div', { class: 'date-row' }, dayGroup, dateInput));

  // ---- note
  const noteInput = h('input', { id: ids.note, class: 'input', type: 'text', maxlength: 120, autocomplete: 'off', placeholder: 'What was it for?' });
  if (preset.note) noteInput.value = preset.note;
  const noteBlock = h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.note }, 'Note ', h('span', { class: 'optional' }, '(optional)')), noteInput);

  // ---- repeats
  const repLabelId = uid('add-rep');
  const endInput = h('input', { id: ids.end, class: 'input', type: 'date', min: addDays(s.date, 1), onInput: () => clearError() });
  describe(endInput);
  const repeatHelp = h('p', { class: 'field-help' });
  const endBlock = h('div', { class: 'repeat-extra' },
    h('label', { class: 'field-label', for: ids.end }, 'Ends ', h('span', { class: 'optional' }, '(optional)')), endInput, repeatHelp);
  const repeatGroup = chips({
    labelledby: repLabelId, value: s.repeat, options: REPEAT_OPTIONS, className: 'seg-track seg-4',
    onChange: (v) => { s.repeat = v; clearError(); paintRepeat(); paintSplit(); },
  });
  const repeatBlock = h('div', { class: 'field' },
    h('p', { id: repLabelId, class: 'field-label' }, icon('repeat', { size: 16 }), 'Repeats'), repeatGroup, endBlock);

  // ---- split this bill (spend paid by you, shared with others through a shared account): split-panel.js
  const split = createSplitPanel({
    sharedAccounts, errId: ids.err,
    onChange: () => { clearError(); paintSplit(); },
    onToggle: () => paintRepeatVisibility(),
  });
  // When the paying or receiving account is a shared one, say what that does to the balance.
  const sharedHelp = h('p', { class: 'field-help shared-help' });

  // ---- pay-later plan: one payment or shares, and which card or account repays it (pay-plan.js)
  const partsLabelId = uid('add-parts');
  const payFromLabelId = uid('add-payfrom');
  const firstId = uid('add-first');
  const partsGroup = chips({
    labelledby: partsLabelId, value: s.parts, className: 'chip-scroll',
    options: PART_OPTIONS.map((n) => ({ value: n, label: n === 1 ? 'Single payment' : `${n} shares` })),
    onChange: (n) => { s.parts = n; clearError(); paintPlan(); },
  });
  const payFromHolder = h('div');
  let payFromGroup = null;
  const firstInput = h('input', { id: firstId, class: 'input', type: 'date', onInput: () => { s.firstDate = firstInput.value; clearError(); paintPlan(); } });
  describe(firstInput);
  const planHelp = h('p', { class: 'field-help', 'aria-live': 'polite' });
  const planBlock = h('div', { class: 'pay-plan' });
  // Filled only for a pay-later purchase, so an ordinary entry has no second date field.
  const planFields = [
    h('div', { class: 'field' }, h('p', { id: partsLabelId, class: 'field-label' }, 'How will you pay it back?'), partsGroup),
    h('div', { class: 'field' }, h('p', { id: payFromLabelId, class: 'field-label' }, 'Charged to'), payFromHolder),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: firstId }, 'First payment on'), firstInput, planHelp),
  ];
  const onPayLater = () => !edit && s.kind === 'spend' && byId.get(s.accountId)?.type === 'pay_later';
  const firstDate = () => s.firstDate ?? (/^\d{4}-\d{2}-\d{2}$/.test(s.date) ? addMonths(s.date, 1) : '');
  let payFromCurrency = null;
  function paintPlan() {
    planBlock.hidden = !onPayLater();
    if (planBlock.hidden) { planBlock.replaceChildren(); return; }
    if (!planBlock.firstChild) planBlock.replaceChildren(...planFields);
    const cur = byId.get(s.accountId).currency;
    if (payFromCurrency !== cur) {
      payFromCurrency = cur;
      const list = payFromAccounts(accounts, cur);
      if (!list.some((a) => a.id === s.payFromId)) s.payFromId = null;
      payFromGroup = chips({
        labelledby: payFromLabelId, value: s.payFromId, className: 'chip-scroll',
        options: list.map((a) => ({ value: a.id, label: a.name, icon: SYMBOL[a.currency] ?? a.currency })),
        onChange: (id) => { s.payFromId = id; clearError(); },
      });
      describe(payFromGroup);
      payFromHolder.replaceChildren(list.length ? payFromGroup : h('p', { class: 'field-help' }, 'Add a card or bank account first.'));
    }
    firstInput.value = firstDate();
    const total = totalOf(amountInput.value, cur);
    const share = total ? Math.floor(total / s.parts) : 0;
    planHelp.textContent = !total || s.parts === 1 ? ''
      : `${s.parts} monthly payments of ${formatMoney(share, cur)}${total % s.parts ? `, the first ${formatMoney(share + (total % s.parts), cur)}` : ''}.`;
  }

  // ---- error + save
  const errText = h('span');
  const errBox = h('p', { id: ids.err, class: 'form-error', 'aria-live': 'polite' }, errText);
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, 'Save');
  const deleteBtn = edit && h('button', {
    type: 'button', class: 'btn btn-danger-quiet delete-btn',
    onClick: async () => {
      if (saving) return;
      saving = true;
      close();
      await deleteEntryWithUndo(store, edit, { returnTo: opener, focusAction: usingKeyboard });
    },
  }, 'Delete entry');

  const fromBlock = h('div', { class: 'field' }, fromLabel, fromGroup);
  const form = h('form', { class: 'entry-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    kindGroup,
    h('div', { class: 'amount-field' }, amountRow, amountEchoEl),
    fromBlock, planBlock, toBlock, sharedHelp, recv.block, catBlock, !edit && sharedAccounts.length > 0 && split.block, dateBlock, noteBlock, !edit && repeatBlock,
    h('div', { class: ['form-foot', edit && 'has-delete'] }, errBox, h('div', { class: 'foot-actions' }, deleteBtn, saveBtn)));

  // ---------------------------------------------------------------- painting (in place)
  const acct = (id) => byId.get(id);
  function paintCurrency() {
    const cur = acct(s.accountId)?.currency ?? 'GBP';
    sym.textContent = SYMBOL[cur] ?? cur;
    curChip.textContent = cur;
    amountInput.setAttribute('aria-label', `Amount in ${cur === 'INR' ? 'rupees' : 'pounds'}`);
  }
  function paintBill() {
    const bill = s.kind === 'transfer' && !!acct(s.toAccountId) && isLiability(acct(s.toAccountId));
    billTag.hidden = !bill;
    saveBtn.textContent = edit ? 'Save changes' : bill ? 'Pay bill' : 'Save';
  }
  const paintReceived = () => recv.paint();
  function paintCategories() {
    if (s.kind === 'transfer') { catBlock.hidden = true; return; }
    catBlock.hidden = false;
    // Live list from the categories setting (custom, renamed; hidden ones left out). An entry being
    // edited keeps its category even if it has since been hidden.
    const settings = store.state.settings;
    const chosen = s.category[s.kind];
    const visible = categoriesFor(settings, s.kind);
    const keepHidden = chosen && !visible.some((c) => c.id === chosen) ? findCategory(settings, s.kind, chosen) : null;
    const base = keepHidden ? [...visible, keepHidden] : visible;
    const list = s.kind === 'spend' ? rankCategories(base, store.state.entries, 'spend') : base;
    const grid = chips({
      labelledby: catLabelId, value: chosen, className: 'cat-grid',
      options: list.map((c) => ({ value: c.id, label: c.label, icon: c.icon })),
      onChange: (id) => { s.category[s.kind] = id; },
    });
    // Show the most-used few first. Hidden chips are skipped by arrow keys and never hold the Tab stop;
    // the chosen category always stays visible (chips().limit keeps it).
    if (list.length <= TOP_CATEGORIES + 2) { catHolder.replaceChildren(grid); return; }
    grid.limit(TOP_CATEGORIES);
    const more = h('button', {
      type: 'button', class: 'btn-link more-cats',
      onClick: () => {
        const firstHidden = [...grid.children].find((b) => b.hidden);
        grid.limit(Infinity);
        more.remove();
        (firstHidden ?? grid).focus();
      },
    }, `All categories (${list.length})`);
    catHolder.replaceChildren(grid, more);
  }
  function paintRepeatHelp() {
    endInput.min = addDays(/^\d{4}-\d{2}-\d{2}$/.test(s.date) ? s.date : today, 1);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? ` from ${fmtDate(s.date)}` : '';
    repeatHelp.textContent = `Repeats ${s.repeat}${from}. Future occurrences are forecast automatically; nothing is added to past dates.`;
  }
  function paintRepeat() {
    endBlock.hidden = s.repeat === 'never';
    paintRepeatHelp();
  }
  // Split is offered for new spending paid from your own account (not from a shared one), not repeating.
  // ...and only with a shared account in the paying account's currency (splits never convert).
  const splitAvailable = () => !edit && s.kind === 'spend' && s.repeat === 'never'
    && !!acct(s.accountId) && !isShared(acct(s.accountId))
    && sharedAccounts.some((a) => a.currency === acct(s.accountId).currency);
  const splitting = () => split.isOn() && splitAvailable();
  function paintSplit() {
    if (edit || !sharedAccounts.length) return;
    split.paint({ available: splitAvailable(), total: totalOf(amountInput.value, acct(s.accountId)?.currency), currency: acct(s.accountId)?.currency });
  }
  function paintRepeatVisibility() {
    if (edit) return;
    // A pay-later purchase has its own schedule, so it doesn't also repeat.
    if (onPayLater() && s.repeat !== 'never') { s.repeat = 'never'; repeatGroup.set('never'); paintRepeat(); }
    repeatBlock.hidden = splitting() || onPayLater();
  }
  function paintSharedHelp() {
    const text = sharedFlowHelp(s.kind, acct(s.accountId), s.kind === 'transfer' ? acct(s.toAccountId) : null);
    sharedHelp.textContent = text;
    sharedHelp.hidden = !text;
  }
  function paintKind() {
    const transfer = s.kind === 'transfer';
    // Shared accounts can't receive income (money paid back is a transfer from them).
    fromGroup.filter((id) => s.kind !== 'income' || !isShared(acct(id)));
    if (s.kind === 'income' && isShared(acct(s.accountId))) {
      s.accountId = defaultAccountId(accounts.filter((a) => !isShared(a)), readLast());
      fromGroup.set(s.accountId);
      paintCurrency();
    }
    fromLabel.textContent = transfer ? 'From' : s.kind === 'income' ? 'Paid into' : 'Paid from';
    toBlock.hidden = !transfer;
    noteInput.placeholder = transfer ? 'Optional reference' : s.kind === 'income' ? 'Who paid you?' : 'What was it for?';
    paintCategories(); paintReceived(); paintBill(); paintSplit(); paintSharedHelp(); paintPlan(); paintRepeatVisibility();
    if (transfer) requestAnimationFrame(() => { fromGroup.reveal(); toGroup.reveal(); });
  }

  // ---------------------------------------------------------------- errors
  const fieldEl = {
    amount: amountInput, account: fromGroup, toAccount: toGroup, toAmount: recvInput, date: dateInput, endDate: endInput,
    ...split.fields,
    firstDate: firstInput,
    get payFrom() { return payFromGroup; },
  };
  function clearError() {
    errText.textContent = '';
    errBox.classList.remove('is-shown');
    for (const el of Object.values(fieldEl)) el?.removeAttribute('aria-invalid');
  }
  function showError(message, field) {
    clearError();
    errBox.replaceChildren(icon('alert', { size: 18 }), errText);
    errText.textContent = message;
    errBox.classList.add('is-shown');
    const el = fieldEl[field];
    if (!el) return;
    el.setAttribute('aria-invalid', 'true');
    if (el.focusChoice) el.focusChoice(); else el.focus();
    el.scrollIntoView?.({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  // ---------------------------------------------------------------- save
  const collect = () => ({
    kind: s.kind, amountText: amountInput.value, accountId: s.accountId,
    toAccountId: s.kind === 'transfer' ? s.toAccountId : undefined, toAmountText: recvInput.value,
    categoryId: s.kind === 'transfer' ? undefined : s.category[s.kind] ?? undefined,
    date: dateInput.value, note: noteInput.value, repeat: s.repeat, endDate: endInput.value,
  });

  async function save() {
    if (saving) return;
    catchUp();
    if (splitting()) { saveSplit(); return; }
    const isRule = !edit && s.repeat !== 'never';
    let rec;
    try {
      // Validate against live accounts at save time: one may have been removed while the sheet was open.
      const { accounts: accs, settings } = store.state;
      rec = isRule ? ruleFromForm(collect(), accs, settings) : entryFromForm(collect(), accs, settings);
      if (onPayLater()) planFor(rec.amount, 'check'); // validate before anything is written
      const planned = edit && accs.find((a) => a.id === edit.accountId)?.instalments?.some((i) => i.entryId === edit.id);
      if (planned && (rec.amount !== edit.amount || rec.accountId !== edit.accountId)) {
        throw Object.assign(new Error('This purchase has a payment plan. Delete it and add it again to change the amount or account.'), { field: 'amount' });
      }
    } catch (e) { showError(e.message, e.field); return; }
    const plan = onPayLater();
    const saved = await write(() => {
      if (!edit) return isRule ? store.addRule(rec) : store.addEntry(rec);
      return store.updateEntry(edit.id, { ...Object.fromEntries(ENTRY_OPTIONAL.map((k) => [k, undefined])), ...rec });
    });
    if (!saved) return;
    if (!edit) writeLast(rec.accountId);
    close();
    if (plan) await savePlan(saved, saved.amount);
    try { preset.onSaved?.(saved); } catch (e) { console.error('onSaved failed', e); }
    // A settle-up that brought a shared account to exactly 0: its past settle-by date is cleared.
    const settled = isRule ? null : await clearSettledSettleBy(store, saved);
    const msg = edit ? 'Changes saved' : savedMessage(rec, isRule, store.state.accounts, store.state.settings);
    const done = toast(settled ? `${msg}. All settled, so its settle-by date was cleared.` : msg, {
      returnTo: opener,
      action: {
        label: 'Undo',
        onClick: () => undo(saved).then(() => settled?.restore())
          .then(() => { toast(edit ? 'Change undone' : 'Removed'); return preset.onUndone?.(saved); })
          .catch(() => toast(edit ? 'Couldn’t undo the change.' : 'Couldn’t undo. Find it in Activity to delete it.')),
      },
    });
    // A plain transfer into pay-later that covers its next instalment: offer to mark it paid.
    if (!edit && !isRule && !preset.onSaved) offerInstalmentPaid(store, saved);
    // Keyboard users get focus on Undo (a toast is otherwise hard to reach); pointer users keep theirs.
    // Wait until the sheet has closed and any route change it caused has re-rendered and focused <main>.
    if (usingKeyboard) closed.then(() => done.focusAction());
  }

  const planFor = (total, entryId) => planFromForm(
    { total, parts: s.parts, date: dateInput.value, firstDate: firstInput.value, payFromId: s.payFromId, accountId: s.accountId },
    store.state.accounts, entryId);

  // The schedule lives on the pay-later account and is tied to the purchase, so undoing the purchase drops it.
  async function savePlan(entry, total) {
    try {
      const acc = store.state.accounts.find((a) => a.id === entry.accountId);
      await store.updateAccount(acc.id, { instalments: [...(acc.instalments ?? []), ...planFor(total, entry.id)] });
    } catch (e) {
      console.warn('payment plan not saved', e);
      toast('Purchase saved, but not its payment plan. Delete it and add it again.');
    }
  }

  // Store write with the sheet's error handling; resolves the stored record(s), or null after an error.
  async function write(fn) {
    saving = true;
    saveBtn.setAttribute('aria-disabled', 'true');
    try { return await fn(); } catch (e) {
      const [msg, field] = STORE_ERRORS[e?.message] ?? ['Couldn’t save. Your details are still here; try again.'];
      saving = false;
      saveBtn.removeAttribute('aria-disabled');
      // The sheet may have been closed meanwhile (Back / a route change): don't report into a detached form.
      if (sheetOpen()) showError(msg, field);
      else toast(`Not saved: ${msg.replace(/ Your details are still here; try again\.$/, '')}`);
      return null;
    }
  }

  // A split bill: spend (my share) + transfer (the others' share) written together, undone together.
  async function saveSplit() {
    let list;
    try {
      const { accounts: accs, settings } = store.state;
      split.checkHeadcount(totalOf(amountInput.value, acct(s.accountId)?.currency));
      list = splitFromForm({ ...collect(), sharedId: split.sharedId(), myShareText: split.myShareText() }, accs, settings, crypto.randomUUID());
      if (onPayLater()) planFor(totalOf(amountInput.value, acct(s.accountId).currency), 'check');
    } catch (e) { showError(e.message, e.field); return; }
    const plan = onPayLater();
    const total = plan ? totalOf(amountInput.value, acct(s.accountId).currency) : 0;
    const saved = await write(() => store.addEntries(list));
    if (!saved) return;
    writeLast(list[0].accountId);
    close();
    if (plan) await savePlan(saved[0], total);
    const done = splitSavedToast(store, saved, opener);
    if (usingKeyboard) closed.then(() => done.focusAction());
  }

  // Undo of an add removes the record; undo of an edit writes the previous fields back.
  function undo(saved) {
    if (!edit) return isRuleSaved(saved) ? store.deleteRule(saved.id) : store.deleteEntry(saved.id);
    const { id, updatedAt, deletedAt, ...before } = edit;
    const patch = Object.fromEntries(ENTRY_OPTIONAL.map((k) => [k, undefined]));
    return store.updateEntry(edit.id, { ...patch, ...before });
  }
  const isRuleSaved = (rec) => 'frequency' in rec;

  // Last input modality inside the sheet decides whether Undo takes focus after saving.
  let usingKeyboard = false;
  form.addEventListener('keydown', () => { usingKeyboard = true; });
  form.addEventListener('pointerdown', () => { usingKeyboard = false; });
  const opener = document.activeElement;
  const sheetOpen = () => !!form.closest('.sheet-root.is-open');

  // Resolves after the sheet has closed and a route change triggered by closing (if any) has rendered.
  let markClosed;
  const closed = new Promise((res) => { markClosed = res; });
  const settle = () => {
    const onHash = () => { clearTimeout(t); setTimeout(markClosed, 0); };
    const t = setTimeout(() => { window.removeEventListener('hashchange', onHash); markClosed(); }, 150);
    window.addEventListener('hashchange', onHash, { once: true });
  };

  paintCurrency(); paintKind(); paintRepeat(); paintSplit(); paintPlan();
  if (preset.amountText) amountEchoEl.update();
  close = openSheet(form, { title, onClose: () => { opts.onClose?.(); settle(); } });
  requestAnimationFrame(() => { fromGroup.reveal(); toGroup.reveal(); }); // chosen chips may sit off-screen
  return close;
}
