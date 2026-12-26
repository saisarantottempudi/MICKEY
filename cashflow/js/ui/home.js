// Home screen. DOM only: every figure comes from homeViewModel (js/ui/home-vm.js).
import { h, icon, money, segmented, toast } from './dom.js';
import { forecastChart } from './chart.js';
import { homeViewModel, forecastTableRows } from './home-vm.js';
import { openAfford } from './afford.js';
import { backupBanner } from './backup-export.js';
import { homeHabits } from './home-habits.js';
import { overviewViewModel } from './overview-vm.js';
import { payInstalment } from './account-detail.js';
import { formatMoney } from '../format.js';
import { convert, FALLBACK_RATES } from '../fx.js';

const OTHER = { GBP: 'INR', INR: 'GBP' };
const THEMES = ['system', 'light', 'dark'];
const THEME_ICON = { system: 'auto', light: 'sun', dark: 'moon' };

let demoBannerDismissed = false; // survives re-renders, not reloads

const fmtDate = (iso, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...opts })
  .format(new Date(`${iso}T00:00:00Z`));
const shortDate = (iso) => fmtDate(iso, { day: 'numeric', month: 'short' });
const longDate = (iso) => fmtDate(iso, { weekday: 'long', day: 'numeric', month: 'long' });

export function relativeDue(days) {
  if (days < -1) return `${-days} days overdue`;
  if (days === -1) return '1 day overdue';
  if (days === 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  return `In ${days} days`;
}

export function render(ctx) {
  const { store, navigate, today } = ctx;
  const state = store.state;
  const vm = homeViewModel(state, today);
  const rates = state.settings.rates ?? FALLBACK_RATES;
  const cur = vm.currency;
  const hasDemo = state.accounts.some((a) => a.isDemo);

  const root = h('div', { class: 'home' },
    header(ctx, cur, state.settings.theme ?? 'system'),
    hasDemo && !demoBannerDismissed && demoBanner(store),
    !vm.isEmpty && backupBanner(ctx),
    vm.isEmpty ? emptyState(store, navigate) : dashboard(ctx, vm, rates));
  return root;
}

function dashboard({ store, navigate, today }, vm, rates) {
  const cur = vm.currency;
  const more = overviewViewModel(store.state, vm, today);
  return h('div', { class: 'dash' },
    headline(vm, more, rates, today),
    safe(vm, today, navigate, store),
    upcoming(store, more.upcoming, cur),
    forecast(vm, cur),
    spent(more.where, cur),
    goal(vm, navigate),
    latest(more.latest),
    homeHabits(store, today));
}

/** One plain sentence: what today allows, what is due next, and the net worth under it. */
function headline(vm, more, rates, today) {
  const { amount, payday } = more.perDay;
  const next = more.upcoming[0];
  return h('div', { class: 'headline' },
    h('p', { class: 'headline-main' }, amount > 0
      ? `You can spend ${formatMoney(amount, vm.currency)} a day.`
      : 'Nothing spare to spend right now.'),
    h('p', { class: 'headline-note' },
      `${payday ? `Until pay on ${shortDate(payday)}` : 'Over the next 30 days'}.`,
      next ? ` Next: ${next.name}, ${relativeDue(next.days).toLowerCase()}.` : ''),
    hero(vm, rates, today));
}

function header({ store, today }, cur, theme) {
  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  return h('header', { class: 'page-head' },
    h('div', { class: 'page-title' },
      h('h1', null, 'Cashflow'),
      h('p', { class: 'page-date' }, longDate(today))),
    h('div', { class: 'page-tools' },
      segmented({
        label: 'Display currency',
        value: cur,
        options: [
          { value: 'INR', label: '₹', ariaLabel: 'Rupees' },
          { value: 'GBP', label: '£', ariaLabel: 'Pounds' },
        ],
        onChange: (v) => store.setSetting('displayCurrency', v),
        className: 'currency-toggle',
      }),
      h('button', {
        type: 'button', id: 'theme-toggle', class: 'icon-btn theme-btn',
        'aria-label': `Theme: ${theme}. Switch to ${next}`, title: `Theme: ${theme}`,
        onClick: () => store.setSetting('theme', next),
      }, icon(THEME_ICON[theme] ?? 'auto'))));
}

function demoBanner(store) {
  const el = h('div', { class: 'banner', role: 'region', 'aria-label': 'Demo data' },
    h('p', null, 'Showing demo data'),
    h('button', {
      type: 'button', class: 'btn-link',
      onClick: async () => {
        try { await store.clearDemo(); toast('Demo data cleared'); } catch (e) {
          toast(e?.message === 'DemoInUse'
            ? 'Can’t clear demo data: some of your own records use demo accounts.'
            : 'Couldn’t clear demo data. Try again.');
        }
      },
    }, 'Clear demo data'),
    h('button', {
      type: 'button', class: 'icon-btn', 'aria-label': 'Hide this message',
      onClick: () => { demoBannerDismissed = true; el.remove(); },
    }, icon('close', { size: 20 })));
  return el;
}

const FEATURES = [
  { icon: 'wallet', title: 'Net worth in ₹ and £', text: 'Every account added up, in the currency you choose.' },
  { icon: 'shield', title: 'Safe to spend', text: 'What you can spend today and still clear bills, card dues and your buffer for 90 days.' },
  { icon: 'trend', title: '90-day forecast', text: 'See your lowest point coming before it arrives.' },
];

// Decorative preview of the forecast: the shape of what Home will show, no numbers.
function ghostPreview() {
  const line = 'M0,46 C30,44 52,40 70,52 S110,92 128,96 S170,60 196,58 S250,74 270,70 S305,40 320,34';
  return h('div', { class: 'empty-preview', 'aria-hidden': 'true' },
    h('div', { class: 'ghost-head' },
      h('span', { class: 'ghost-bar ghost-bar-sm' }),
      h('span', { class: 'ghost-bar ghost-bar-lg' })),
    h('div', { class: 'ghost-chart' },
      h('svg', { viewBox: '0 0 320 120', preserveAspectRatio: 'none', class: 'ghost-svg' },
        h('defs', null,
          h('linearGradient', { id: 'ghost-fill', x1: '0', y1: '0', x2: '0', y2: '1' },
            h('stop', { offset: '0%', class: 'chart-fill-top' }),
            h('stop', { offset: '100%', class: 'chart-fill-bottom' }))),
        h('path', { d: `${line}L320,120L0,120Z`, fill: 'url(#ghost-fill)' }),
        h('path', { d: line, class: 'ghost-line', 'vector-effect': 'non-scaling-stroke' })),
      h('span', { class: 'chart-low ghost-low', style: { left: '40%', top: '80%' } }),
      h('span', { class: 'ghost-tag', style: { left: '40%', top: '80%' } }, 'Lowest point')));
}

function emptyState(store, navigate) {
  return h('section', { class: 'empty', 'aria-labelledby': 'empty-title' },
    ghostPreview(),
    h('div', { class: 'empty-body' },
      h('h2', { id: 'empty-title', class: 'empty-title' }, 'Start with one account'),
      h('p', { class: 'empty-lede' },
        'Add a bank account, card or cash, in pounds or rupees. Cashflow does the adding up.'),
      h('ul', { class: 'features' }, FEATURES.map((f) => h('li', { class: 'feature' },
        h('span', { class: 'feature-icon', 'aria-hidden': 'true' }, icon(f.icon, { size: 22 })),
        h('div', null, h('p', { class: 'feature-title' }, f.title), h('p', { class: 'feature-text' }, f.text))))),
      h('div', { class: 'empty-actions' },
        h('button', { type: 'button', class: 'btn btn-primary', onClick: () => navigate('#/accounts') }, 'Add your first account'),
        h('button', {
          type: 'button', class: 'btn',
          onClick: async () => {
            try { await store.loadDemo(); } catch { toast('Couldn’t load demo data. Try again.'); }
          },
        }, 'Try demo data')),
      h('p', { class: 'muted empty-note' }, 'Everything stays on this device.')));
}

function hero(vm, rates, today) {
  const other = OTHER[vm.currency];
  const converted = convert(vm.netWorth, vm.currency, other, rates);
  const rate = Number.isFinite(rates.GBP_INR) && rates.GBP_INR > 0 ? rates.GBP_INR : FALLBACK_RATES.GBP_INR;
  const staleText = rates.source === 'fallback'
    ? 'Using a placeholder exchange rate until live rates load.'
    : `Exchange rate from ${shortDate(rates.asOf ?? today)} may be out of date.`;
  return h('section', { class: 'hero', 'aria-labelledby': 'nw-label' },
    h('p', { id: 'nw-label', class: 'label' }, 'Net worth'),
    h('p', { class: ['hero-figure', vm.netWorth < 0 && 'is-negative'] }, money(vm.netWorth, vm.currency)),
    h('p', { class: 'hero-sub' },
      h('span', { class: 'money' }, `≈ ${formatMoney(converted, other)}`),
      h('span', { class: 'hero-rate' }, ` at £1 = ${formatMoney(Math.round(rate * 100), 'INR')}`)),
    vm.ratesStale && h('p', { class: 'stale-note' }, icon('info', { size: 16 }), staleText));
}

// Subtext for Safe to spend now (same horizon and buffer as Can I afford). Spending the figure today
// leaves you exactly AT the buffer (or zero) at the low point.
export function safeHelp(vm, today) {
  const level = vm.buffer > 0 ? 'your buffer' : 'zero';
  const levelFull = vm.buffer > 0 ? `your ${formatMoney(vm.buffer, vm.currency)} buffer` : 'zero';
  const n = vm.forecastDays;
  if (vm.safeBelowBuffer) return `You’re already below ${levelFull} today.`;
  const onToday = !vm.safeLowDate || vm.safeLowDate <= today;
  if (vm.safeToSpend === 0) {
    return onToday ? `You’re at ${levelFull} today.` : `Your forecast falls below ${levelFull} on ${shortDate(vm.safeLowDate)}.`;
  }
  return onToday
    ? `Spend this today and you’d be at ${level} now; the next ${n} days stay at or above it.`
    : `Spend this today and you’d be at ${level} on ${shortDate(vm.safeLowDate)}, your lowest point in the next ${n} days.`;
}

function safe(vm, today, navigate, store) {
  const help = safeHelp(vm, today);
  return h('section', { class: 'safe', 'aria-labelledby': 'safe-label' },
    h('div', { class: 'safe-text' },
      h('p', { id: 'safe-label', class: 'label' }, 'Safe to spend now'),
      h('p', { class: ['safe-figure', vm.safeToSpend === 0 && 'is-zero'] }, money(vm.safeToSpend, vm.currency)),
      h('p', { class: 'safe-help' }, help)),
    h('div', { class: 'safe-actions' },
      h('button', { type: 'button', class: 'btn', onClick: () => openAfford(store), 'aria-haspopup': 'dialog' }, 'Can I afford…?'),
      h('button', { type: 'button', class: 'btn btn-primary', onClick: () => navigate('#/add') }, icon('plus', { size: 20 }), 'Add')));
}

function forecast(vm, cur) {
  const pts = vm.forecast.points;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const mid = pts[Math.floor(pts.length / 2)];
  const low = vm.forecast.lowest;
  const label = `90-day forecast of spending money: ${formatMoney(first.balance, cur)} today, `
    + `${formatMoney(last.balance, cur)} on ${shortDate(last.date)}. `
    + `Lowest ${formatMoney(low.balance, cur)} on ${shortDate(low.date)}`
    + `${vm.buffer > 0 ? `, buffer ${formatMoney(vm.buffer, cur)}` : ''}.`;
  const lowClass = low.balance < 0 ? 'danger' : low.balance < vm.buffer ? 'warning' : '';
  return h('section', { class: 'forecast', 'aria-labelledby': 'fc-title' },
    h('div', { class: 'section-head' },
      h('h2', { id: 'fc-title' }, 'Next 90 days'),
      vm.forecast.estimated && h('p', { class: 'section-meta' }, 'Includes your usual spending')),
    forecastChart({
      points: pts,
      buffer: vm.buffer,
      label,
      lowLabel: formatMoney(low.balance, cur),
      xLabels: [{ at: 0, text: 'Today' }, { at: 0.5, text: shortDate(mid.date) }, { at: 1, text: shortDate(last.date) }],
    }),
    h('dl', { class: 'forecast-legend' },
      h('div', { class: 'legend-item legend-low' },
        h('dt', null, h('span', { class: 'legend-dot', 'aria-hidden': 'true' }), 'Lowest'),
        h('dd', null, h('span', { class: ['money', lowClass] }, formatMoney(low.balance, cur)), h('span', { class: 'muted' }, ` on ${shortDate(low.date)}`))),
      h('div', { class: 'legend-item' },
        h('dt', null, `On ${shortDate(last.date)}`),
        h('dd', null, h('span', { class: 'money' }, formatMoney(last.balance, cur))))),
    h('details', { class: 'month-table forecast-table' },
      h('summary', null, 'Show as a table'),
      h('table', null,
        h('caption', { class: 'visually-hidden' }, `Forecast spending money by week, ${cur}`),
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Date'), h('th', { scope: 'col', class: 'num' }, 'Spending money'))),
        h('tbody', null, forecastTableRows(pts, low).map((r) => h('tr', null,
          h('th', { scope: 'row' }, shortDate(r.date), r.lowest && h('span', { class: 'muted' }, ' (lowest)')),
          h('td', { class: 'num money' }, formatMoney(r.balance, cur))))))));
}

const card = (name, title, meta, ...body) => h('section', { class: ['panel', name], 'aria-labelledby': `${name}-title` },
  h('div', { class: 'section-head' }, h('h2', { id: `${name}-title` }, title), meta), ...body);

function upcoming(store, bills, cur) {
  return card('upcoming', 'Coming up', null,
    bills.length === 0
      ? h('p', { class: 'muted panel-empty' }, 'Nothing due in the next 30 days.')
      : h('ul', { class: 'owed-list' }, bills.map((b) => h('li', {
        class: ['owed-item', b.days <= 7 && 'is-soon', b.days < 0 && 'is-overdue'], dataset: { motion: `bill-${b.key}` },
      },
      h('span', { class: 'owed-mark', 'aria-hidden': 'true' }),
      h('div', { class: 'owed-text' },
        h('span', { class: 'owed-name' }, b.name),
        h('span', { class: 'owed-when' }, relativeDue(b.days), h('span', { class: 'muted' }, `, ${shortDate(b.date)}`))),
      h('div', { class: 'owed-end' },
        h('span', { class: 'owed-amount money' }, formatMoney(b.amount, cur)),
        b.payAccountId && h('button', {
          type: 'button', class: 'btn btn-small', 'aria-haspopup': 'dialog', 'aria-label': `Pay ${b.name}`,
          onClick: () => payInstalment(store, b.payAccountId),
        }, 'Pay'))))));
}

function spent(where, cur) {
  const top = where.items[0]?.amount || 1;
  return card('spent', 'Where it went', where.total > 0 && h('p', { class: 'section-meta money' }, formatMoney(where.total, cur)),
    where.items.length === 0
      ? h('p', { class: 'muted panel-empty' }, 'Nothing spent yet this month.')
      : h('ul', { class: 'spent-list' }, where.items.map((c) => h('li', { dataset: { motion: `spent-${c.categoryId}` } },
        h('a', { class: 'spent-row', href: '#/insights' },
          h('span', { class: 'spent-name' }, c.label),
          h('span', { class: 'money' }, formatMoney(c.amount, cur)),
          h('span', { class: 'spent-bar', 'aria-hidden': 'true' }, h('span', { style: { width: `${Math.round((c.amount / top) * 100)}%` } })))))));
}

function latest(rows) {
  return card('latest', 'Latest', h('a', { class: 'panel-link', href: '#/transactions' }, 'View all'),
    rows.length === 0
      ? h('p', { class: 'muted panel-empty' }, 'No entries yet.')
      : h('ul', { class: 'latest-list' }, rows.map((r) => h('li', { dataset: { motion: `latest-${r.id}` } },
        h('span', { class: 'latest-text' }, h('span', { class: 'latest-title' }, r.title), h('span', { class: 'muted' }, shortDate(r.date))),
        h('span', { class: ['money', `tone-${r.kind}`] }, r.amountDisplay)))));
}

/** Progress ring (decorative; callers give the text). Also used by the Goals screen. */
export function ring(pct) {
  const R = 34;
  const C = 2 * Math.PI * R;
  const p = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  return h('div', { class: 'ring' },
    h('svg', { viewBox: '0 0 80 80', width: 80, height: 80, 'aria-hidden': 'true' },
      h('circle', { class: 'ring-track', cx: 40, cy: 40, r: R }),
      h('circle', {
        class: 'ring-fill', cx: 40, cy: 40, r: R,
        'stroke-dasharray': `${C}`, 'stroke-dashoffset': `${C * (1 - p / 100)}`, transform: 'rotate(-90 40 40)',
      })),
    h('span', { class: 'ring-pct', 'aria-hidden': 'true' }, `${p}%`));
}

function goal(vm, navigate) {
  const g = vm.goal;
  if (!g) {
    return h('section', { class: 'panel goal is-empty', 'aria-labelledby': 'goal-title' },
      h('h2', { id: 'goal-title' }, 'Savings goal'),
      h('p', { class: 'muted' }, 'Set a target, like a move fund or a visa fee, and see when you’ll reach it.'),
      h('button', { type: 'button', class: 'btn', onClick: () => navigate('#/goals') }, 'Set a target'));
  }
  const status = g.statusText; // same wording as the Goals screen (goalStatus)
  const tone = g.tone;
  return h('section', {
    class: 'panel goal', 'aria-labelledby': 'goal-title',
  },
  h('a', { class: 'goal-link', href: '#/goals', 'aria-label': `${g.name}: ${g.pct}% saved. ${status.replace(/\.$/, '')}. Open goals` }),
  ring(g.pct),
  h('div', { class: 'goal-text' },
    h('h2', { id: 'goal-title' }, g.name),
    h('p', { class: 'goal-amounts money' }, `${formatMoney(g.saved, g.currency)} of ${formatMoney(g.targetAmount, g.currency)}`),
    h('p', { class: ['goal-status', tone] }, status)),
  h('span', { class: 'goal-chevron', 'aria-hidden': 'true' }, icon('chevron', { size: 20 })));
}
