// "Split this bill" panel of the Add sheet, plus the help lines for shared (split) accounts.
// Pure parts (splitHelp, sharedFlowHelp) are DOM-free and tested; createSplitPanel builds the DOM and
// keeps its own state in its closure (the Add sheet owns saving; see add-entry.js and js/split.js).
import { h, icon, chips, toast } from './dom.js';
import { equalShare, splitUndoIds, MIN_PEOPLE, MAX_PEOPLE } from '../split.js';
import { isShared } from '../models.js';
import { formatMoney, parseOpening, amountText, looksCommaDecimal, COMMA_DECIMAL_MESSAGE, symbolMismatch } from '../format.js';
import { SYMBOL, uid, savedMessage } from './entry-sheet-parts.js';

export const PEOPLE_HELP = `Enter how many people share the bill, ${MIN_PEOPLE} to ${MAX_PEOPLE}, or type your share.`;
const SHARE_HELP = 'Enter your share, like 3.34, or 0 if you paid for everyone.';

const peopleOf = (text) => (/^\d{1,2}$/.test(String(text ?? '').trim()) ? Number(String(text).trim()) : NaN);

/**
 * Live help under the split fields. total: the bill in minor units (null if not valid yet).
 * Returns {equal, text}: equal is my equal share (null when it can't be worked out); while My share is
 * untouched it follows `equal`.
 */
export function splitHelp({ total, peopleText, myShareText, touched, currency, sharedName }) {
  const people = peopleOf(peopleText);
  let equal = null;
  let peopleProblem = null;
  if (total) {
    try { equal = equalShare(total, people); } catch (e) {
      peopleProblem = Number.isInteger(people) && people >= MIN_PEOPLE && people <= MAX_PEOPLE ? e.message : PEOPLE_HELP;
    }
  }
  if (!total) return { equal: null, text: 'Enter the whole bill above; your share fills in as an equal split.' };
  if (equal == null && !touched) return { equal, text: peopleProblem };
  const raw = touched ? String(myShareText ?? '').trim() : amountText(equal);
  let mine = null;
  const wrong = raw ? symbolMismatch(raw, currency) : null;
  if (wrong) return { equal, text: wrong };
  if (raw) { try { mine = parseOpening(raw); } catch { mine = null; } }
  if (mine == null) return { equal, text: looksCommaDecimal(raw) ? COMMA_DECIMAL_MESSAGE : SHARE_HELP };
  if (mine >= total) return { equal, text: `Your share must be less than the bill (${formatMoney(total, currency)}). Use 0 if you paid for everyone.` };
  const lead = equal != null && mine === equal ? `Equal split between ${people}${total % people ? ', you cover the odd pence' : ''}. ` : '';
  return { equal, text: `${lead}Others owe you ${formatMoney(total - mine, currency)}, added to ${sharedName ?? 'the shared account'}.` };
}

/** What spending from / a transfer to or from a shared account does to its balance ('' if no shared account). */
export function sharedFlowHelp(kind, src, dst) {
  if (kind === 'spend' && isShared(src)) return `Your share of a bill someone else paid. ${src.name} goes down: you owe them more.`;
  if (kind !== 'transfer') return '';
  if (isShared(dst)) return `Settling up or lending: ${dst.name} goes up (they owe you more, or you owe less).`;
  if (isShared(src)) return `Money paid back to you: ${src.name} goes down (they owe you less).`;
  return '';
}

/**
 * The panel. sharedAccounts: visible shared accounts. errId: the sheet's error line (aria-describedby).
 * onChange(): something changed (the sheet clears its error and repaints).
 * Returns {block, fields, isOn(), sharedId(), myShareText(), checkHeadcount(total), paint({available, total, currency})}.
 */
export function createSplitPanel({ sharedAccounts, errId, onChange, onToggle }) {
  const st = { on: false, sharedId: sharedAccounts[0]?.id ?? null, touched: false };
  const ids = { people: uid('split-people'), share: uid('split-share'), help: uid('split-help'), with: uid('split-with') };
  const byId = new Map(sharedAccounts.map((a) => [a.id, a]));

  const toggle = h('input', {
    type: 'checkbox', class: 'switch',
    onChange: () => { st.on = toggle.checked; onToggle?.(st.on); onChange(); if (st.on) people.focus(); },
  });
  const group = chips({
    labelledby: ids.with, value: st.sharedId, className: 'chip-scroll',
    options: sharedAccounts.map((a) => ({ value: a.id, label: a.name, icon: SYMBOL[a.currency] ?? a.currency, ariaLabel: `${a.name}, ${a.currency}` })),
    onChange: (id) => { st.sharedId = id; onChange(); },
  });
  group.setAttribute('aria-describedby', errId);
  const people = h('input', {
    id: ids.people, class: 'input people-input', type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: 2, value: '2',
    onInput: () => onChange(), onFocus: () => people.select(),
  });
  people.setAttribute('aria-describedby', `${ids.help} ${errId}`);
  const sym = h('span', { class: 'input-sym', 'aria-hidden': 'true' });
  const share = h('input', {
    id: ids.share, class: 'input money', type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00',
    onInput: () => { st.touched = share.value.trim() !== ''; onChange(); },
  });
  share.setAttribute('aria-describedby', `${ids.help} ${errId}`);
  const help = h('p', { id: ids.help, class: 'field-help split-help', 'aria-live': 'polite' });
  const body = h('div', { class: 'split-body' },
    h('div', { class: 'field' },
      h('p', { id: ids.with, class: 'field-label' }, 'Split with'),
      sharedAccounts.length > 1 ? group : h('p', { class: 'split-with' }, icon('people', { size: 18 }), sharedAccounts[0]?.name ?? '')),
    h('div', { class: 'field-pair split-pair' },
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.people }, 'People, including you'), people),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.share }, 'My share'), h('div', { class: 'input-affix' }, sym, share))),
    help);
  const block = h('div', { class: 'split-block' },
    h('label', { class: 'switch-row split-toggle' }, toggle,
      h('span', null, h('span', { class: 'switch-label' }, icon('split', { size: 18 }), 'Split this bill'),
        h('span', { class: 'field-help' }, 'You paid for everyone. Your share is your spending; the rest is owed to you.'))),
    body);

  return {
    block,
    fields: { shared: group, people, myShare: share },
    isOn: () => st.on,
    sharedId: () => st.sharedId,
    myShareText: () => share.value,
    /** Before saving with an untouched share: a bad head count is the real problem (throws {field:'people'}). */
    checkHeadcount(total) { if (!st.touched && total) equalShare(total, peopleOf(people.value)); },
    /** available: offer the panel at all; total: the bill (minor units or null); currency: the paying account's. */
    paint({ available, total, currency }) {
      block.hidden = !available;
      body.hidden = !(available && st.on);
      if (body.hidden) return;
      // Splits never convert: only shared accounts in the paying account's currency are offered.
      group.filter((id) => byId.get(id)?.currency === currency);
      if (byId.get(st.sharedId)?.currency !== currency) {
        st.sharedId = sharedAccounts.find((a) => a.currency === currency)?.id ?? null;
        group.set(st.sharedId);
      }
      sym.textContent = SYMBOL[currency] ?? currency;
      const r = splitHelp({ total, peopleText: people.value, myShareText: share.value, touched: st.touched, currency, sharedName: byId.get(st.sharedId)?.name });
      if (!st.touched) share.value = r.equal != null ? amountText(r.equal) : '';
      help.textContent = r.text;
    },
  };
}

/**
 * Toast after a split bill was saved, with one Undo for both records. If one half was deleted since,
 * Undo removes whatever is still there. Returns the toast handle.
 */
export function splitSavedToast(store, saved, returnTo) {
  const transfer = saved.find((r) => r.kind === 'transfer');
  const spend = saved.find((r) => r.kind === 'spend');
  const shared = store.state.accounts.find((a) => a.id === transfer.toAccountId);
  const mine = spend ? `${savedMessage(spend, false, store.state.accounts, store.state.settings)}. ` : '';
  return toast(`${mine}${formatMoney(transfer.amount, transfer.currency)} owed to you in ${shared?.name ?? 'the shared account'}`, {
    returnTo,
    action: {
      label: 'Undo',
      onClick: () => {
        const left = splitUndoIds(store.state.entries, saved);
        if (!left.length) { toast('Already removed'); return; }
        store.deleteEntries(left)
          .then(() => toast(left.length === saved.length ? 'Removed the split bill' : 'Removed the rest of the split bill'))
          .catch(() => toast('Couldn’t undo. Find it in Activity to delete it.'));
      },
    },
  });
}
