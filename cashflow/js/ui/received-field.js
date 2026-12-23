// "Amount received" field of the Add sheet for cross-currency transfers, with the implied rate line.
// DOM only; state is read through the getters the sheet passes in (moved out of add-entry.js, no
// behaviour change).
import { h } from './dom.js';
import { formatMoney, amountOrNull, amountText } from '../format.js';
import { convert, FALLBACK_RATES } from '../fx.js';
import { amountEchoFor } from './amount-echo.js';
import { SYMBOL } from './entry-sheet-parts.js';


/**
 * opts: {id, store, amountInput, src(), dst(), isTransfer(), onInput(), initial (minor units or null)}.
 * Returns {block, input, paint()}: paint() shows the field only for a transfer between currencies.
 */
export function receivedField({ id, store, amountInput, src, dst, isTransfer, onInput, initial = null }) {
  const label = h('label', { class: 'field-label', for: id });
  const input = h('input', {
    id, class: 'input money', type: 'text', inputmode: 'decimal', autocomplete: 'off',
    onInput: () => { onInput(); paintRate(); },
  });
  if (initial != null) input.value = amountText(initial);
  const rateNote = h('p', { class: 'field-help money' });
  const echo = amountEchoFor(input, () => dst()?.currency ?? 'GBP');
  const block = h('div', { class: 'field' }, label, input, echo, rateNote);
  const rates = () => store.state.settings.rates ?? FALLBACK_RATES;

  function paintRate() {
    const a = src(); const b = dst();
    if (!a || !b) return;
    const sent = amountOrNull(amountInput.value, a.currency);
    const got = amountOrNull(input.value, b.currency);
    const market = formatMoney(convert(100, 'GBP', 'INR', rates()), 'INR');
    if (!sent || !got) { rateNote.textContent = `Current rate £1 = ${market}. Enter what arrived to record your rate.`; return; }
    const [gbp, inr] = a.currency === 'GBP' ? [sent, got] : [got, sent];
    rateNote.textContent = `Works out at £1 = ${formatMoney(Math.round((inr / gbp) * 100), 'INR')} (current rate ${market}).`;
  }
  function paint() {
    const a = src(); const b = dst();
    const show = isTransfer() && a && b && a.currency !== b.currency;
    block.hidden = !show;
    if (!show) return;
    label.textContent = `Amount received in ${b.currency === 'INR' ? 'rupees' : 'pounds'} (${SYMBOL[b.currency]})`;
    const amt = parseOrNull(amountInput.value);
    input.placeholder = amt ? `About ${formatMoney(convert(amt, a.currency, b.currency, rates()), b.currency)}` : '0.00';
    echo.update();
    paintRate();
  }
  return { block, input, paint };
}
