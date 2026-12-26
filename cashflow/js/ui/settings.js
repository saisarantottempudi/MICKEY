// Settings screen (#/settings). Simple choices (currency, theme) apply in place; everything with a
// form opens a sheet (settings-sheets.js, settings-data.js), so store notifications never wipe input.
import { legalLinks } from './legal.js';
import { h, icon, segmented, toast } from './dom.js';
import { formatMoney } from '../format.js';
import { FALLBACK_RATES } from '../fx.js';
import { bufferSetting, effectiveBuffer, rateStatus } from '../settings-logic.js';
import { categoriesFor } from '../categories.js';
import { rulesViewModel } from './settings-vm.js';
import { openBufferSheet, openRateSheet, openCategoriesSheet, openRulesSheet } from './settings-sheets.js';
import { dataSection } from './settings-data.js';
import { syncSection } from './settings-sync.js';
import { securitySection } from './settings-security.js';
import { calendarSection } from './settings-calendar.js';

export const APP_VERSION = '0.1.0';
const fmtDate = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })
  .format(new Date(`${iso}T00:00:00Z`));

export function render(ctx) {
  const { store, today } = ctx;
  const s = store.state.settings;
  const cur = s.displayCurrency === 'INR' ? 'INR' : 'GBP';
  const rates = s.rates ?? FALLBACK_RATES;

  return h('div', { class: 'settings' },
    h('header', { class: 'page-head' }, h('div', { class: 'page-title' }, h('h1', null, 'Settings'))),
    section('Display', 'set-display',
      choiceRow('Show amounts in', 'Totals and charts use this currency.', segmented({
        label: 'Show amounts in', value: cur, className: 'set-seg',
        options: [{ value: 'GBP', label: '£ Pounds' }, { value: 'INR', label: '₹ Rupees' }],
        onChange: (v) => saveChoice(store, 'displayCurrency', v),
      })),
      choiceRow('Theme', 'System follows your device’s light or dark setting.', segmented({
        label: 'Theme', value: s.theme === 'light' || s.theme === 'dark' ? s.theme : 'system', className: 'set-seg',
        options: [{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }],
        onChange: (v) => saveChoice(store, 'theme', v),
      }))),
    section('Money', 'set-money',
      bufferRow(store, s, cur, rates),
      rateRow(store, rates)),
    section('Organise', 'set-organise',
      navRow({
        icon: 'filter', title: 'Categories',
        value: categoryCount(s),
        onClick: () => openCategoriesSheet(store),
      }),
      navRow({
        icon: 'repeat', title: 'Repeating items',
        value: rulesText(store, today),
        onClick: () => openRulesSheet(store),
      })),
    section('Security', 'set-security', securitySection(ctx)),
    section('Data', 'set-data', dataSection(ctx)),
    section('Sync', 'set-sync', syncSection(ctx)),
    section('Calendar', 'set-calendar', calendarSection(ctx)),
    section('About', 'set-about',
      h('div', { class: 'about' },
        h('p', null, h('strong', null, 'MICKEY'), ` version ${APP_VERSION}`),
        h('p', null, 'Your data stays on this device. There are no analytics and no tracking. '
          + 'If you set up sync, your records are also sent to your own Supabase project, where only your user can read them (and, if you create a calendar link, whoever has that link can read your dated tasks); without sync, nothing you enter leaves this device. '
          + 'To show exchange rates, MICKEY asks api.frankfurter.dev for the current pound-to-rupee rate; that request carries no money data, though like any web request it shows that service your IP address.'),
        legalLinks(),
        h('p', { class: 'muted' }, 'Clearing your browser’s site data erases everything. Export a backup from Data above to keep a copy.'))));
}

function section(title, id, ...children) {
  return h('section', { class: 'set-section', 'aria-labelledby': id },
    h('h2', { id, class: 'set-heading' }, title),
    h('div', { class: 'panel set-panel' }, children));
}

function choiceRow(title, help, control) {
  return h('div', { class: 'set-choice' },
    h('div', { class: 'set-text' }, h('span', { class: 'set-title' }, title), h('span', { class: 'set-value' }, help)),
    control);
}

/** A row that opens a sheet: icon, title, current value, chevron. */
export function navRow({ icon: ic, title, value, onClick, tone }) {
  return h('button', { type: 'button', class: 'set-row', 'aria-haspopup': 'dialog', onClick },
    h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon(ic, { size: 20 })),
    h('span', { class: 'set-text' },
      h('span', { class: 'set-title' }, title),
      value && h('span', { class: ['set-value', tone] }, value)),
    h('span', { class: 'set-chev', 'aria-hidden': 'true' }, icon('chevron', { size: 18 })));
}

function bufferRow(store, s, cur, rates) {
  const b = bufferSetting(s);
  let value = 'None. Safe to spend uses everything above zero.';
  if (b.amount) {
    value = `${formatMoney(b.amount, b.currency)} kept aside`;
    if (b.currency !== cur) value += ` (about ${formatMoney(effectiveBuffer(s, cur, rates), cur)})`;
  }
  return navRow({ icon: 'shield', title: 'Safety buffer', value, onClick: () => openBufferSheet(store) });
}

/** Saves a Display choice; a failed write (e.g. storage full or blocked) says so instead of failing silently. */
async function saveChoice(store, key, value) {
  try { await store.setSetting(key, value); } catch (e) {
    console.warn('setting not saved', key, e);
    toast('Couldn’t save that change. Try again.');
  }
}

function rateRow(store, rates) {
  const st = rateStatus(rates);
  const rate = formatMoney(Math.round(rates.GBP_INR * 100), 'INR');
  const when = st.kind === 'fallback' ? 'until live rates load' : st.kind === 'manual' ? `since ${fmtDate(rates.asOf)}` : `from ${fmtDate(rates.asOf)}`;
  return navRow({
    icon: 'trend', title: 'Exchange rate',
    value: h('span', null, h('span', { class: 'money' }, `£1 = ${rate}`), `. ${st.label}, ${when}`),
    tone: st.kind === 'stale' || st.kind === 'fallback' ? 'warning' : null, // a rate you set is information, not a warning
    onClick: () => openRateSheet(store),
  });
}

function categoryCount(s) {
  const all = [...categoriesFor(s, 'spend', { includeHidden: true }), ...categoriesFor(s, 'income', { includeHidden: true })];
  const hidden = all.filter((c) => c.hidden).length;
  const custom = all.filter((c) => !c.builtIn).length;
  const parts = [`${all.length} categories`];
  if (custom) parts.push(`${custom} your own`);
  if (hidden) parts.push(`${hidden} hidden`);
  return parts.join(', ');
}

function rulesText(store, today) {
  const rows = rulesViewModel(store.state, today);
  if (!rows.length) return 'None yet. Choose Repeats when you add an entry.';
  const active = rows.filter((r) => !r.ended).length;
  return `${active} active${rows.length > active ? `, ${rows.length - active} ended` : ''}`;
}
