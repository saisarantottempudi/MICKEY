// Settings sheets: safety buffer, exchange rate, repeating items (rules). Pure logic lives in
// settings-logic.js / settings-vm.js; this file is DOM only. List sheets subscribe to the store and
// repaint their list; forms open in their own sheet so a repaint never wipes typing.
import { animateRedraw } from '../motion.js';
import { h, icon, chips, openSheet, toast } from './dom.js';
import { formatMoney, amountText, today as localToday } from '../format.js';
import { FALLBACK_RATES } from '../fx.js';
import { refreshRates } from '../rates-refresh.js';
import { bufferSetting, bufferFromForm, effectiveBuffer, manualRates, clearManualRates, rateStatus, parseRate } from '../settings-logic.js';
import { rulesViewModel, rulePatchFromForm } from './settings-vm.js';
import { amountEchoFor } from './amount-echo.js';
import { SYMBOL, uid, fmtDate, errorLine } from './entry-sheet-parts.js';
export { openCategoriesSheet } from './settings-categories.js';

const longDate = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })
  .format(new Date(`${iso}T00:00:00Z`));

// ---------------------------------------------------------------- safety buffer
export function openBufferSheet(store) {
  const s = store.state.settings;
  const b = bufferSetting(s);
  let currency = b.currency;
  const ids = { amt: uid('buf-amt'), err: uid('buf-err'), cur: uid('buf-cur') };
  const err = errorLine(ids.err);
  const sym = h('span', { class: 'input-sym', 'aria-hidden': 'true' }, SYMBOL[currency]);
  const input = h('input', {
    id: ids.amt, class: 'input', type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00',
    value: b.amount ? amountText(b.amount) : '', autofocus: true, 'aria-describedby': `${ids.err} ${ids.amt}-help`,
    onInput: () => { err.clear(); paintHint(); },
  });
  const echo = amountEchoFor(input, () => currency);
  const hint = h('p', { id: `${ids.amt}-help`, class: 'field-help' });
  const paintHint = () => {
    const display = store.state.settings.displayCurrency === 'INR' ? 'INR' : 'GBP';
    let text = 'Safe to spend and Can I afford keep this much aside. Leave empty for no buffer.';
    try {
      const v = bufferFromForm({ amountText: input.value, currency });
      if (v.buffer && currency !== display) {
        text += ` About ${formatMoney(effectiveBuffer(v, display, store.state.settings.rates ?? FALLBACK_RATES), display)} at today’s rate.`;
      }
    } catch { /* the echo shows the problem */ }
    hint.textContent = text;
  };
  const curGroup = chips({
    labelledby: ids.cur, value: currency, className: 'seg-track cur-chips',
    options: [{ value: 'GBP', label: '£ Pounds' }, { value: 'INR', label: '₹ Rupees' }],
    onChange: (v) => { currency = v; sym.textContent = SYMBOL[v]; echo.update(); err.clear(); paintHint(); },
  });
  let close = () => {};
  const form = h('form', {
    class: 'entry-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      let v;
      try { v = bufferFromForm({ amountText: input.value, currency }); } catch (x) { err.show(x.message, input); return; }
      try { await store.setSettings(v); } catch { err.show('Couldn’t save. Try again.'); return; }
      close();
      toast(v.buffer ? `Safety buffer set to ${formatMoney(v.buffer, v.bufferCurrency)}` : 'Safety buffer removed');
    },
  },
  h('div', { class: 'field' },
    h('label', { class: 'field-label', for: ids.amt }, 'Keep aside'),
    h('div', { class: 'input-affix' }, sym, input), echo,
    h('p', { id: ids.cur, class: 'visually-hidden' }, 'Buffer currency'), curGroup, hint),
  h('p', { class: 'field-help' }, 'The buffer keeps its currency: switching what amounts are shown in converts it, so it stays the same amount of money.'),
  h('div', { class: 'form-foot' }, err.box, h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, 'Save buffer')));
  paintHint();
  if (b.amount) echo.update();
  close = openSheet(form, { title: 'Safety buffer' });
  return close;
}

// ---------------------------------------------------------------- exchange rate
export function openRateSheet(store) {
  const ids = { rate: uid('rate-in'), err: uid('rate-err') };
  const err = errorLine(ids.err);
  const status = h('div', { class: 'rate-status', 'aria-live': 'polite' });
  const input = h('input', {
    id: ids.rate, class: 'input', type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: 'e.g. 119.75',
    'aria-describedby': `${ids.err} ${ids.rate}-help`, onInput: () => err.clear(),
  });
  const liveBtn = h('button', { type: 'button', class: 'btn', onClick: () => useLive() });
  let busy = false;

  function paint() {
    const r = store.state.settings.rates ?? FALLBACK_RATES;
    const st = rateStatus(r);
    const src = {
      live: `Live rate from Frankfurter, dated ${longDate(r.asOf)}.`,
      stale: `Couldn’t refresh: last live rate, dated ${longDate(r.asOf)}.`,
      manual: `Your own rate, set ${longDate(r.asOf)}. It stays until you switch back to the live rate.`,
      fallback: 'A placeholder until a live rate loads. It isn’t a real market rate.',
    }[st.kind];
    status.replaceChildren(
      h('p', { class: 'rate-figure money' }, `£1 = ${formatMoney(Math.round(r.GBP_INR * 100), 'INR')}`),
      h('p', { class: ['rate-tag', `is-${st.kind}`] }, icon(st.kind === 'live' ? 'check' : st.kind === 'manual' ? 'edit' : 'info', { size: 16 }), st.label),
      h('p', { class: 'field-help' }, src));
    liveBtn.replaceChildren(icon('repeat', { size: 18 }), r.source === 'manual' ? 'Use live rate' : 'Check for a new rate');
    if (!input.value && r.source === 'manual') input.placeholder = String(r.GBP_INR);
  }

  async function useLive() {
    if (busy) return;
    busy = true;
    liveBtn.setAttribute('aria-disabled', 'true');
    const before = store.state.settings.rates ?? FALLBACK_RATES;
    try {
      if (before.source === 'manual') await store.setSetting('rates', clearManualRates(before));
      await refreshRates(store);
      const r = store.state.settings.rates ?? FALLBACK_RATES;
      toast(r.source === 'api' && !r.stale
        ? `Using the live rate: £1 = ${formatMoney(Math.round(r.GBP_INR * 100), 'INR')}`
        : 'Couldn’t reach the rate service. Using the last known rate for now.');
    } catch { toast('Couldn’t update the rate. Try again.'); }
    busy = false;
    liveBtn.removeAttribute('aria-disabled');
  }

  const form = h('form', {
    class: 'entry-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      let next;
      try {
        parseRate(input.value);
        next = manualRates(input.value, store.state.settings.rates ?? FALLBACK_RATES, localToday());
      } catch (x) { err.show(x.message, input); return; }
      try { await store.setSetting('rates', next); } catch { err.show('Couldn’t save. Try again.'); return; }
      input.value = '';
      toast(`Using your rate: £1 = ${formatMoney(Math.round(next.GBP_INR * 100), 'INR')}`);
    },
  },
  status,
  h('div', { class: 'field' },
    h('label', { class: 'field-label', for: ids.rate }, 'Use your own rate'),
    h('div', { class: 'input-affix rate-affix' }, h('span', { class: 'input-sym', 'aria-hidden': 'true' }, '₹'), input),
    h('p', { id: `${ids.rate}-help`, class: 'field-help' }, 'Rupees for one pound, e.g. the rate your bank or transfer service gives you.')),
  h('div', { class: 'form-foot' }, err.box,
    h('div', { class: 'foot-actions' }, liveBtn, h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, 'Save my rate'))));

  const off = store.subscribe(paint);
  paint();
  return openSheet(form, { title: 'Exchange rate', onClose: off });
}

// ---------------------------------------------------------------- repeating items (rules)
export function openRulesSheet(store) {
  const list = h('div', { class: 'rule-host' });
  const today = localToday();
  function paint() {
    const focusKey = document.activeElement?.dataset?.key;
    const rows = rulesViewModel(store.state, today);
    animateRedraw(list, () => list.replaceChildren(rows.length
      ? h('ul', { class: 'rule-list' }, rows.map((r) => h('li', { class: ['rule-row', r.ended && 'is-ended'], dataset: { motion: `rule-${r.id}` } },
        h('div', { class: 'rule-text' },
          h('p', { class: 'rule-title' }, r.title, h('span', { class: ['rule-amt', 'money', `tone-${r.kind}`] }, r.amountText)),
          h('p', { class: 'rule-meta' }, r.cadence, ', ', r.kind === 'transfer' ? `${r.accountName} → ${r.toAccountName}` : r.accountName),
          h('p', { class: 'rule-next' }, r.ended ? `Ended${r.endDate ? ` ${fmtDate(r.endDate)}` : ''}` : `Next ${fmtDate(r.nextDate)}${r.endDate ? `, ends ${fmtDate(r.endDate)}` : ''}`)),
        h('div', { class: 'rule-actions' },
          h('button', {
            type: 'button', class: 'icon-btn expands', dataset: { key: `edit-${r.id}`, label: 'Edit' }, 'aria-haspopup': 'dialog', 'aria-label': `Edit ${r.title}`,
            onClick: () => { const rec = store.state.rules.find((x) => x.id === r.id); if (rec) openRuleEdit(store, rec); },
          }, icon('edit', { size: 20 })),
          h('button', {
            type: 'button', class: 'icon-btn is-danger expands', dataset: { key: `del-${r.id}`, label: 'Delete' }, 'aria-label': `Delete ${r.title}`,
            onClick: () => deleteRule(store, r, list),
          }, icon('trash', { size: 20 }))))))
      : h('p', { class: 'muted panel-empty' }, 'Nothing repeats yet. When you add an entry, choose Repeats (weekly, monthly or yearly) and it shows up here.')));
    if (focusKey) list.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  }
  const off = store.subscribe(paint);
  paint();
  return openSheet(h('div', { class: 'rules-sheet' },
    h('p', { class: 'field-help' }, 'Repeating income, bills and transfers. The forecast projects them; nothing is added to Activity until you record it.'),
    list), { title: 'Repeating items', onClose: off });
}

async function deleteRule(store, r, list) {
  try { await store.deleteRule(r.id); } catch { toast('Couldn’t delete it. It may already be gone.'); return; }
  (list.querySelector('[data-key^="edit-"]') ?? list.closest('.sheet'))?.focus();
  toast(`Deleted ${r.title}`, {
    action: {
      label: 'Undo',
      onClick: () => store.restoreRule(r.id).then(() => toast(`Restored ${r.title}`))
        .catch((e) => toast(e?.message === 'UnknownAccount' ? 'Couldn’t restore: its account was deleted.' : 'Couldn’t restore it.')),
    },
  });
}

function openRuleEdit(store, rule) {
  const ids = { amt: uid('rule-amt'), end: uid('rule-end'), err: uid('rule-err') };
  const err = errorLine(ids.err);
  const input = h('input', {
    id: ids.amt, class: 'input', type: 'text', inputmode: 'decimal', autocomplete: 'off', value: amountText(rule.amount),
    autofocus: true, 'aria-describedby': ids.err, onInput: () => err.clear(),
  });
  const echo = amountEchoFor(input, () => rule.currency);
  const end = h('input', { id: ids.end, class: 'input', type: 'date', min: rule.startDate, value: rule.endDate ?? '', 'aria-describedby': ids.err, onInput: () => err.clear() });
  let close = () => {};
  const form = h('form', {
    class: 'entry-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      let patch;
      try { patch = rulePatchFromForm({ amountText: input.value, endDate: end.value }, rule); } catch (x) {
        err.show(x.message, x.field === 'endDate' ? end : input); return;
      }
      try { await store.updateRule(rule.id, patch); } catch { err.show('Couldn’t save. Try again.'); return; }
      close();
      toast('Repeating item updated');
    },
  },
  h('div', { class: 'field' },
    h('label', { class: 'field-label', for: ids.amt }, 'Amount'),
    h('div', { class: 'input-affix' }, h('span', { class: 'input-sym', 'aria-hidden': 'true' }, SYMBOL[rule.currency]), input), echo),
  h('div', { class: 'field' },
    h('label', { class: 'field-label', for: ids.end }, 'Ends ', h('span', { class: 'optional' }, '(optional)')), end,
    h('p', { class: 'field-help' }, 'Changes apply to future occurrences in the forecast. Entries you’ve already recorded don’t change.')),
  h('div', { class: 'form-foot' }, err.box, h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, 'Save changes')));
  echo.update();
  close = openSheet(form, { title: 'Edit repeating item' });
  return close;
}
