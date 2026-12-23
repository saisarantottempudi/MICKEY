// Add / edit goal sheet. Validation is pure (goalFromForm in goals-vm.js); form state lives in the
// sheet's closure, so store notifications never touch what is being typed.
import { h, icon, chips, openSheet, toast } from './dom.js';
import { goalFromForm, eligibleAccounts, GOAL_NAME_MAX } from './goals-vm.js';
import { amountEchoFor } from './amount-echo.js';
import { amountText, today as localToday } from '../format.js';
import { SYMBOL, uid, refocusOpener } from './entry-sheet-parts.js';

/** Open the goal form. goal: an existing goal record to edit (shows Delete), or nothing to add one. */
export function openGoalSheet(store, goal = null) {
  const today = localToday();
  const accounts = eligibleAccounts(store.state.accounts, goal?.accountIds ?? []);
  const opener = document.activeElement;
  const ids = { err: uid('goal-err'), name: uid('goal-name'), amt: uid('goal-amt'), date: uid('goal-date'), acc: uid('goal-acc'), cur: uid('goal-cur') };
  let currency = goal?.currency ?? (store.state.settings.displayCurrency === 'INR' ? 'INR' : 'GBP');
  let saving = false;
  let close = () => {};

  const nameInput = h('input', { id: ids.name, class: 'input', type: 'text', maxlength: GOAL_NAME_MAX, autocomplete: 'off', placeholder: 'e.g. Visa fee', value: goal?.name ?? '', autofocus: true, 'aria-describedby': ids.err, onInput: () => clearError() });
  const sym = h('span', { class: 'input-sym', 'aria-hidden': 'true' }, SYMBOL[currency]);
  const amountInput = h('input', { id: ids.amt, class: 'input', type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00', value: goal ? amountText(goal.targetAmount) : '', 'aria-describedby': ids.err, onInput: () => clearError() });
  const echo = amountEchoFor(amountInput, () => currency);
  const curGroup = chips({
    labelledby: ids.cur, value: currency, className: 'seg-track cur-chips',
    options: [{ value: 'GBP', label: '£ Pounds' }, { value: 'INR', label: '₹ Rupees' }],
    onChange: (v) => { currency = v; sym.textContent = SYMBOL[v]; echo.update(); clearError(); },
  });
  const dateInput = h('input', { id: ids.date, class: 'input', type: 'date', min: today, value: goal?.targetDate ?? '', 'aria-describedby': ids.err, onInput: () => { clearError(); paintDate(); } });
  const noDate = h('button', { type: 'button', class: 'btn-link', onClick: () => { dateInput.value = ''; paintDate(); dateInput.focus(); } }, 'No deadline');
  const dateHelp = h('p', { class: 'field-help' });
  const paintDate = () => {
    noDate.hidden = !dateInput.value;
    dateHelp.textContent = dateInput.value ? 'You’ll see how much a month it takes to get there in time.' : 'Optional. Without a deadline you’ll see when you’ll reach it at your current pace.';
  };

  const checks = accounts.map((a) => h('input', {
    type: 'checkbox', class: 'switch', value: a.id, checked: goal ? (goal.accountIds ?? []).includes(a.id) : false,
    onChange: () => clearError(),
  }));
  const accList = h('div', { class: 'goal-accounts', role: 'group', 'aria-labelledby': ids.acc, 'aria-describedby': ids.err },
    accounts.length
      ? accounts.map((a, i) => h('label', { class: 'switch-row goal-acc' }, checks[i],
        h('span', null, h('span', { class: 'switch-label' }, a.name), h('span', { class: 'visually-hidden' }, ', '), h('span', { class: 'muted' }, `${a.currency === 'INR' ? 'Rupees' : 'Pounds'}${a.hidden ? ', hidden' : ''}`))))
      : h('p', { class: 'muted' }, 'You have no savings, current or cash accounts yet. ', h('a', { href: '#/accounts' }, 'Add an account'), ' first.'));

  const errText = h('span');
  const errBox = h('p', { id: ids.err, class: 'form-error', 'aria-live': 'polite' }, errText);
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, goal ? 'Save changes' : 'Add goal');
  const deleteBtn = goal && h('button', { type: 'button', class: 'btn btn-danger-quiet delete-btn', onClick: () => remove() }, 'Delete goal');

  const form = h('form', { class: 'entry-form goal-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.name }, 'Name'), nameInput),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: ids.amt }, 'Target'),
      h('div', { class: 'input-affix' }, sym, amountInput), echo,
      h('p', { id: ids.cur, class: 'visually-hidden' }, 'Goal currency'), curGroup),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: ids.date }, 'Deadline ', h('span', { class: 'optional' }, '(optional)')),
      h('div', { class: 'date-row' }, dateInput, noDate), dateHelp),
    h('div', { class: 'field' },
      h('p', { id: ids.acc, class: 'field-label' }, 'Accounts that hold this money'),
      h('p', { class: 'field-help' }, 'Their whole balance counts towards the goal. Cards, pay-later and shared (split) accounts can’t hold savings, so they aren’t listed.'),
      accList),
    h('div', { class: ['form-foot', goal && 'has-delete'] }, errBox, h('div', { class: 'foot-actions' }, deleteBtn, saveBtn)));

  const fieldEl = { name: nameInput, amount: amountInput, currency: curGroup, date: dateInput, accounts: checks[0] ?? accList };
  function clearError() {
    errBox.classList.remove('is-shown'); errText.textContent = '';
    for (const el of Object.values(fieldEl)) el?.removeAttribute?.('aria-invalid');
  }
  function showError(message, field) {
    clearError();
    errBox.replaceChildren(icon('alert', { size: 18 }), errText);
    errText.textContent = message;
    errBox.classList.add('is-shown');
    const el = fieldEl[field];
    if (!el) return;
    if (field !== 'accounts') el.setAttribute('aria-invalid', 'true');
    if (el.focusChoice) el.focusChoice(); else el.focus();
  }

  async function save() {
    if (saving) return;
    let rec;
    try {
      rec = goalFromForm({
        name: nameInput.value, amountText: amountInput.value, currency, targetDate: dateInput.value,
        accountIds: checks.filter((c) => c.checked).map((c) => c.value), keepDate: goal?.targetDate,
      }, store.state.accounts, today);
    } catch (e) { showError(e.message, e.field); return; }
    saving = true;
    try {
      await store.saveGoal(goal ? { ...rec, id: goal.id } : rec);
    } catch {
      saving = false;
      showError('Couldn’t save the goal. Try again.');
      return;
    }
    close();
    toast(goal ? `Saved ${rec.name}` : `Added ${rec.name}`);
  }

  async function remove() {
    if (saving) return;
    saving = true;
    close();
    try { await store.deleteGoal(goal.id); } catch { toast('Couldn’t delete the goal. It may already be gone.'); return; }
    toast(`Deleted ${goal.name}`, {
      returnTo: opener,
      action: {
        label: 'Undo',
        onClick: () => store.restoreGoal(goal.id).then(() => toast(`Restored ${goal.name}`)).catch(() => toast('Couldn’t restore the goal.')),
      },
    });
  }

  paintDate();
  if (goal) echo.update();
  close = openSheet(form, { title: goal ? 'Edit goal' : 'New goal', onClose: refocusOpener(opener) });
  return close;
}
