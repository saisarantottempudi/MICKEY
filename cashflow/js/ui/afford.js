// "Can I afford it?" sheet. Informational only: nothing is saved. Logic in entry-form.js (affordFromForm).
// The verdict recomputes on every keystroke and on store changes (e.g. rates landing); typed values
// live in this closure, so a re-render of <main> never touches them.
import { h, icon, chips, money, openSheet } from './dom.js';
import { affordFromForm, AFFORD_DAYS, AFFORD_MAX_DAYS, COMMA_DECIMAL_MESSAGE } from './entry-form.js';
import { amountEchoFor } from './amount-echo.js';
import { formatMoney, addDays, today as localToday } from '../format.js';

const SYMBOL = { GBP: '£', INR: '₹' };
const fmtDate = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })
  .format(new Date(`${iso}T00:00:00Z`));

/** Open the Can I afford sheet. opts.onClose runs after it closes. Returns close(). */
export function openAfford(store, opts = {}) {
  const today = localToday();
  const display = store.state.settings.displayCurrency === 'INR' ? 'INR' : 'GBP';
  const s = { currency: display };

  const sym = h('span', { class: 'amount-sym', 'aria-hidden': 'true' }, SYMBOL[s.currency]);
  const amountInput = h('input', {
    class: 'amount-input', type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00',
    autofocus: true, 'aria-label': 'Price', onInput: update,
  });
  const curGroup = chips({
    label: 'Currency', value: s.currency, className: 'cur-chips',
    options: [{ value: 'GBP', label: '£ GBP', ariaLabel: 'Pounds' }, { value: 'INR', label: '₹ INR', ariaLabel: 'Rupees' }],
    onChange: (c) => { s.currency = c; sym.textContent = SYMBOL[c]; echo.update(); update(); },
  });

  const dateId = `afford-date-${Math.random().toString(36).slice(2, 7)}`;
  const dateInput = h('input', {
    id: dateId, class: 'input', type: 'date', value: today, min: today, max: addDays(today, AFFORD_MAX_DAYS),
    onInput: () => { dayGroup.set(dayValue()); update(); },
  });
  const dayValue = () => (dateInput.value === today ? 'today' : dateInput.value === addDays(today, 7) ? 'week' : null);
  const dayGroup = chips({
    label: 'Quick dates', value: 'today', className: 'day-chips',
    options: [{ value: 'today', label: 'Today' }, { value: 'week', label: 'In a week' }],
    onChange: (v) => { dateInput.value = v === 'week' ? addDays(today, 7) : today; update(); },
  });

  const echo = amountEchoFor(amountInput, () => s.currency);
  const verdict = h('div', { class: 'verdict', 'aria-live': 'polite', 'aria-atomic': 'true' });
  // Verdict sits right under the price so it stays visible above the phone keyboard while typing.
  const form = h('form', { class: 'entry-form afford-form', novalidate: true, onSubmit: (e) => e.preventDefault() },
    h('div', { class: 'amount-field' },
      h('div', { class: 'amount-row', onClick: (e) => { if (e.target !== amountInput) amountInput.focus(); } }, sym, amountInput),
      h('div', { class: 'afford-sub' }, echo, curGroup)),
    verdict,
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: dateId }, 'When'),
      h('div', { class: 'date-row' }, dayGroup, dateInput)),
    h('p', { class: 'field-help' }, `Checks your forecast for the next ${AFFORD_DAYS} days, including bills, card dues and your usual spending. Nothing is saved.`));

  function neutral(text) {
    verdict.className = 'verdict is-neutral';
    verdict.replaceChildren(h('p', { class: 'verdict-body' }, text));
  }

  function update() {
    const state = store.state;
    if (!state.accounts.some((a) => !a.deletedAt)) {
      verdict.className = 'verdict is-neutral';
      verdict.replaceChildren(h('p', { class: 'verdict-body' }, 'Add an account first so there’s a forecast to check against. '),
        h('a', { class: 'btn-link', href: '#/accounts' }, 'Add an account'));
      return;
    }
    if (!amountInput.value.trim()) { neutral('Enter a price to see how it fits your forecast.'); return; }
    let r;
    try {
      r = affordFromForm({ amountText: amountInput.value, currency: s.currency, date: dateInput.value }, state, today);
    } catch (e) {
      const hints = {
        'Enter a valid date': 'Choose a date to check.',
        'Pick a date within the next year': 'Pick a date from today to a year ahead.',
        [COMMA_DECIMAL_MESSAGE]: COMMA_DECIMAL_MESSAGE,
      };
      neutral(hints[e.message] ?? (e.message.startsWith('That looks like') ? e.message : 'Enter a price above zero, like 49.99.'));
      return;
    }
    const cur = r.currency;
    const buffer = r.buffer;
    const low = h('span', { class: 'verdict-low' }, money(r.lowest.balance, cur));
    let title; let ic; let body;
    if (r.verdict === 'yes') {
      title = 'Yes, you can afford it'; ic = 'check';
      body = ['Your lowest balance would be ', low, ` on ${fmtDate(r.lowest.date)}`, buffer > 0 ? ', still above your buffer.' : '.'];
    } else if (r.verdict === 'tight') {
      title = 'Tight — you’d dip below your buffer'; ic = 'alert';
      body = ['Your lowest balance would be ', low, ` on ${fmtDate(r.lowest.date)}, under your ${formatMoney(buffer, cur)} buffer.`];
    } else {
      title = `Not yet — you’d be ${formatMoney(r.shortfall, cur)} short`; ic = 'stop';
      body = ['Your balance would fall to ', low, ` on ${fmtDate(r.lowest.date)}.`];
    }
    verdict.className = `verdict is-${r.verdict}`;
    verdict.replaceChildren(
      h('span', { class: 'verdict-icon', 'aria-hidden': 'true' }, icon(ic, { size: 28 })),
      h('div', { class: 'verdict-text' },
        h('p', { class: 'verdict-title' }, title),
        h('p', { class: 'verdict-body' }, body),
        s.currency !== cur && h('p', { class: 'verdict-note money' }, `Price is about ${formatMoney(r.purchaseAmount, cur)}.`)));
  }

  const unsubscribe = store.subscribe(update);
  update();
  return openSheet(form, {
    title: 'Can I afford it?',
    onClose: () => { unsubscribe(); opts.onClose?.(); },
  });
}
