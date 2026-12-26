// Accounts screen (#/accounts). DOM only: figures come from accountsViewModel (accounts-vm.js).
// The account detail, delete and pay-bill flows live in sheets (account-detail.js); the form in
// account-sheet.js.
import { h, icon, money, toast } from './dom.js';
import { accountsViewModel } from './accounts-vm.js';
import { ACCOUNT_TYPE_INFO } from './account-form.js';
import { openAccountSheet } from './account-sheet.js';
import { openAccountDetail, payInstalment } from './account-detail.js';
import { formatMoney } from '../format.js';
import { relativeDue } from './home.js';
import { daysBetween } from './home-vm.js';

let showHidden = false; // survives re-renders, not reloads

const TYPE = Object.fromEntries(ACCOUNT_TYPE_INFO.map((t) => [t.type, t]));
const fmt = (iso, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T00:00:00Z`));
export const shortDate = (iso) => fmt(iso, { day: 'numeric', month: 'short' });
export const longDate = (iso) => fmt(iso, { day: 'numeric', month: 'short', year: 'numeric' });
const pct = (r) => `${Math.round(r * 100)}%`;

export function render(ctx) {
  const { store, today } = ctx;
  const vm = accountsViewModel(store.state, today, { showHidden });
  const cur = vm.currency;
  const add = () => openAccountSheet(store);

  const head = h('header', { class: 'page-head' },
    h('div', { class: 'page-title' }, h('h1', null, 'Accounts')),
    !vm.isEmpty && h('button', { type: 'button', class: 'btn btn-primary', onClick: add, 'aria-haspopup': 'dialog' },
      icon('plus', { size: 20 }), 'Add account'));

  if (vm.isEmpty) return h('div', { class: 'accounts' }, head, emptyState(store, add));

  const hiddenNote = vm.hiddenCount > 0 && !showHidden
    ? ` Includes ${vm.hiddenCount} hidden account${vm.hiddenCount > 1 ? 's' : ''}.` : '';
  return h('div', { class: 'accounts' },
    head,
    h('section', { class: 'acc-summary hero-card', 'aria-labelledby': 'acc-nw' },
      h('p', { id: 'acc-nw', class: 'label' }, 'Net worth'),
      h('p', { class: ['acc-total', vm.total < 0 && 'is-negative'] }, money(vm.total, cur)),
      h('p', { class: 'acc-total-note' }, `Balances as of today, in ${cur === 'INR' ? 'rupees' : 'pounds'}.${hiddenNote}`)),
    vm.groups.length === 0 && h('p', { class: 'muted panel-empty' }, 'All your accounts are hidden.'),
    h('div', { class: 'acc-groups' }, vm.groups.map((g) => group(g, cur, store, today))),
    vm.hiddenCount > 0 && h('div', { class: 'acc-hidden-toggle' },
      h('button', {
        type: 'button', id: 'show-hidden', class: 'switch-btn', role: 'switch', 'aria-checked': String(showHidden),
        onClick: () => { showHidden = !showHidden; rerender(ctx); },
      }, h('span', { class: 'switch-track', 'aria-hidden': 'true' }, h('span', { class: 'switch-thumb' })),
      `Show hidden accounts (${vm.hiddenCount})`)));
}

// The router re-renders on store changes only; a local toggle swaps <main>'s content itself.
function rerender(ctx) {
  const main = document.getElementById('main');
  if (!main) return;
  main.replaceChildren(render(ctx));
  main.querySelector('#show-hidden')?.focus({ preventScroll: true });
}

function group(g, cur, store, today) {
  const titleId = `acc-g-${g.id}`;
  return h('section', { class: 'acc-group', 'aria-labelledby': titleId },
    h('div', { class: 'section-head' },
      h('h2', { id: titleId }, g.title),
      h('p', { class: 'section-meta money' }, g.totalText ?? formatMoney(g.total, cur))),
    h('ul', { class: 'acc-list panel' }, g.rows.map((r) => row(r, cur, store, today))),
    g.note && h('p', { class: 'group-note' }, icon('info', { size: 16 }), g.note));
}

function row(r, cur, store, today) {
  const t = TYPE[r.type] ?? TYPE.current;
  const showConverted = r.currency !== cur;
  const shared = r.type === 'shared';
  // Shared balances read as an amount plus words for the direction (never colour alone).
  const shown = shared ? Math.abs(r.balance) : r.balance;
  const main = h('button', {
    type: 'button', class: 'acc-row', 'aria-haspopup': 'dialog',
    onClick: () => openAccountDetail(store, r.id),
  },
  h('span', { class: 'acc-icon', 'aria-hidden': 'true' }, icon(t.icon, { size: 22 })),
  h('span', { class: 'acc-text' },
    h('span', { class: 'acc-name' }, h('span', { class: 'acc-name-text' }, r.name), r.hidden && h('span', { class: 'tag' }, 'Hidden')),
    h('span', { class: 'acc-meta' }, metaLine(r))),
  h('span', { class: 'acc-amounts' },
    h('span', { class: ['acc-balance', r.balance < 0 && 'is-owed', shared && `dir-${r.direction}`] }, money(shown, r.currency)),
    showConverted && h('span', { class: 'acc-converted money' }, `≈ ${formatMoney(shared ? Math.abs(r.converted) : r.converted, cur)}`)));

  return h('li', { class: 'acc-item', dataset: { motion: `acc-${r.id}` } },
    main,
    r.utilisation != null && utilBar(r),
    r.dueDate && r.type === 'credit_card' && duePill(r, today),
    r.instalments && instalments(r, store, today));
}

function metaLine(r) {
  const t = TYPE[r.type]?.label ?? 'Account';
  if (r.type === 'pot') return r.parentName ? `Pot in ${r.parentName}` : 'Pot';
  if (r.type === 'deposit') return `${r.rateAPR != null ? `${r.rateAPR}% interest, matures` : 'Matures'} ${r.maturityDate ? longDate(r.maturityDate) : 'date not set'}`;
  if (r.type === 'savings' && r.rateAPR != null) return `Savings, ${r.rateAPR}% a year`;
  if (r.type === 'credit_card') return 'Credit card';
  if (r.type === 'shared') {
    return r.settleBy && r.direction === 'owe' ? `${r.statusText}, settle by ${shortDate(r.settleBy)}` : r.statusText;
  }
  if (r.type === 'pay_later') {
    const left = r.instalments.filter((i) => !i.paid).length;
    return left ? `Pay-later, ${left} instalment${left > 1 ? 's' : ''} left` : 'Pay-later, all paid';
  }
  return t;
}

/** Utilisation as a bar AND text, never colour alone. */
export function utilBar(r) {
  const owed = Math.max(0, -r.balance);
  const ratio = r.utilisation;
  const level = ratio >= 0.9 ? 'is-high' : ratio >= 0.5 ? 'is-mid' : '';
  const text = `${formatMoney(owed, r.currency)} of ${formatMoney(r.creditLimit, r.currency)} · ${pct(ratio)}`;
  return h('div', { class: ['util', level] },
    h('div', {
      class: 'util-track', role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100',
      'aria-valuenow': String(Math.min(100, Math.round(ratio * 100))), 'aria-label': `Credit used: ${text}`,
    }, h('span', { class: 'util-fill', style: { width: `${Math.min(100, ratio * 100)}%` } })),
    h('p', { class: 'util-text money', 'aria-hidden': 'true' }, text, ratio > 1 && h('span', { class: 'util-over' }, ' over limit')));
}

export function duePill(r, today) {
  const days = daysBetween(today, r.dueDate);
  const tone = days < 0 ? 'is-overdue' : days <= 7 ? 'is-soon' : '';
  return h('p', { class: ['due-pill', tone] },
    icon('calendar', { size: 16 }),
    h('span', null, `${relativeDue(days)}, ${shortDate(r.dueDate)}`),
    h('span', { class: 'money due-amt' }, formatMoney(r.dueAmount, r.currency)));
}

const payFromText = (store, id) => {
  const name = id && store.state.accounts.find((a) => a.id === id && !a.deletedAt)?.name;
  return name ? `, from ${name}` : '';
};

/** Pay-later instalments: unpaid first (next due first) each with Pay; paid ones collapsed. */
export function instalments(r, store, today, beforePay = () => {}) {
  const unpaid = r.instalments.filter((i) => !i.paid);
  const paid = r.instalments.filter((i) => i.paid);
  return h('div', { class: 'inst' },
    unpaid.length > 0 && h('ul', { class: 'inst-list', 'aria-label': `${r.name} instalments due` }, unpaid.map((i, n) => {
      const days = daysBetween(today, i.dueDate);
      const tone = days < 0 ? 'is-overdue' : days <= 7 ? 'is-soon' : '';
      return h('li', { class: ['inst-row', tone, n === 0 && 'is-next'] },
        h('span', { class: 'inst-mark', 'aria-hidden': 'true' }),
        h('span', { class: 'inst-when' }, h('span', { class: 'inst-rel' }, relativeDue(days)), h('span', { class: 'muted' }, ` ${shortDate(i.dueDate)}${payFromText(store, i.payFromId)}`)),
        h('span', { class: 'inst-amt money' }, formatMoney(i.amount, r.currency)),
        h('button', {
          type: 'button', class: 'btn btn-small', 'aria-haspopup': 'dialog',
          'aria-label': `Pay ${formatMoney(i.amount, r.currency)} instalment due ${shortDate(i.dueDate)}`,
          onClick: () => { beforePay(); payInstalment(store, r.id, i); },
        }, 'Pay'));
    })),
    paid.length > 0 && h('details', { class: 'inst-paid' },
      h('summary', null, `${paid.length} paid`),
      h('ul', { class: 'inst-list' }, paid.map((i) => h('li', { class: 'inst-row is-paid' },
        h('span', { class: 'inst-mark', 'aria-hidden': 'true' }),
        h('span', { class: 'inst-when' }, icon('check', { size: 16 }), ` Paid, was due ${shortDate(i.dueDate)}`),
        h('span', { class: 'inst-amt money' }, formatMoney(i.amount, r.currency)))))));
}

function emptyState(store, add) {
  return h('section', { class: 'acc-empty', 'aria-labelledby': 'acc-empty-title' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon('bank', { size: 28 })),
    h('h2', { id: 'acc-empty-title', class: 'empty-title' }, 'No accounts yet'),
    h('p', { class: 'empty-lede' }, 'Add the places your money lives: a current account, savings, a card, cash. Pounds or rupees.'),
    h('div', { class: 'empty-actions' },
      h('button', { type: 'button', class: 'btn btn-primary', onClick: add, 'aria-haspopup': 'dialog' }, 'Add your first account'),
      h('button', {
        type: 'button', class: 'btn',
        onClick: async () => { try { await store.loadDemo(); } catch { toast('Couldn’t load demo data. Try again.'); } },
      }, 'Try demo data')),
    h('p', { class: 'muted empty-note' }, 'Everything stays on this device.'));
}

