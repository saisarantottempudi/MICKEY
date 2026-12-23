// Income vs spending per month as an inline SVG column chart. Accessible: role="img" with a text
// summary (the screen also offers a table). "In" bars are solid, "Out" bars are hatched with an
// outline, so the two never rely on colour alone; each month has a native tooltip (<title>).
import { h } from './dom.js';
import { formatMoney } from '../format.js';

const W = 320;
const H = 168;
const TOP = 16;
const BOTTOM = 22; // month labels
const PLOT_H = H - TOP - BOTTOM;
const LOCALES = { INR: 'en-IN', GBP: 'en-GB' };
let uid = 0;

const COMPACT = new Map();
/** "£1.2K", "₹3.4L": short amounts for axis labels only (full amounts are in the table). */
export function compactMoney(minor, currency) {
  let f = COMPACT.get(currency);
  if (!f) {
    f = new Intl.NumberFormat(LOCALES[currency] ?? 'en-GB', { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 });
    COMPACT.set(currency, f);
  }
  return f.format(minor / 100).replace(/(\d)k$/, "$1K"); // older ICU (Node 20) writes a lowercase k
}

/** False when every month is zero (the screen shows a note instead of an empty chart). */
/** The chart's text alternative: range, the spending (or, with no spending, income) peak, and the last month. */
export function chartSummary(monthly, cur) {
  const last = monthly[monthly.length - 1];
  const peakOf = (k) => monthly.reduce((a, b) => (b[k] > a[k] ? b : a), monthly[0]);
  const spendPeak = peakOf('spend');
  const incomePeak = peakOf('income');
  const peak = spendPeak.spend > 0
    ? `Highest spending ${formatMoney(spendPeak.spend, cur)} in ${monthName(spendPeak.month)}. `
    : `No spending in these months. ${incomePeak.income > 0 ? `Highest income ${formatMoney(incomePeak.income, cur)} in ${monthName(incomePeak.month)}. ` : 'No income either. '}`;
  return `Income and spending per month, ${monthName(monthly[0].month)} to ${monthName(last.month)}. ${peak}`
    + `${monthName(last.month)}: in ${formatMoney(last.income, cur)}, out ${formatMoney(last.spend, cur)}.`;
}

export const hasMonthlyData = (monthly) => monthly.some((m) => m.income > 0 || m.spend > 0);

/** Round up to 1, 2 or 5 x 10^n so gridlines land on friendly values. */
export function niceMax(v) {
  if (!(v > 0)) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((m) => m * p).find((x) => x >= v);
}

// Column with a 4px rounded top anchored to the baseline.
function column(x, w, hgt) {
  const y = TOP + PLOT_H - hgt;
  const r = Math.min(4, w / 2, hgt);
  if (hgt <= 0) return '';
  return `M${x},${TOP + PLOT_H}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${TOP + PLOT_H}Z`;
}

const monthName = (m) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${m}-01T00:00:00Z`));

export function monthChart(monthly, cur) {
  const id = `hatch-${++uid}`;
  const top = niceMax(Math.max(0, ...monthly.flatMap((m) => [m.income, m.spend])));
  const n = monthly.length;
  const group = W / n;
  const bw = Math.max(4, Math.min(16, group * 0.3));
  const y = (v) => (v / top) * PLOT_H;
  const label = chartSummary(monthly, cur);

  return h('svg', { viewBox: `0 0 ${W} ${H}`, class: 'month-chart', role: 'img', 'aria-label': label },
    h('defs', null,
      h('pattern', { id, width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
        h('line', { x1: 0, y1: 0, x2: 0, y2: 5, class: 'hatch-line' }))),
    [0, 0.5, 1].map((f) => h('g', { class: 'grid' },
      h('line', { x1: 0, x2: W, y1: TOP + PLOT_H - f * PLOT_H, y2: TOP + PLOT_H - f * PLOT_H, class: f === 0 ? 'axis-line' : 'grid-line' }),
      f > 0 && h('text', { x: 0, y: TOP + PLOT_H - f * PLOT_H - 4, class: 'axis-text' }, compactMoney(top * f, cur)))),
    monthly.map((m, i) => {
      const cx = group * i + group / 2;
      const tip = `${monthName(m.month)}: in ${formatMoney(m.income, cur)}, out ${formatMoney(m.spend, cur)}, net ${formatMoney(m.net, cur)}`;
      return h('g', { class: 'month' },
        h('title', null, tip),
        h('rect', { x: group * i, y: 0, width: group, height: H, class: 'hit' }),
        h('path', { d: column(cx - bw - 1, bw, y(m.income)), class: 'bar-in' }),
        h('path', { d: column(cx + 1, bw, y(m.spend)), class: 'bar-out', fill: `url(#${id})` }),
        h('text', { x: cx, y: H - 6, class: ['axis-text', 'month-label', i === n - 1 && 'is-current'], 'text-anchor': 'middle' }, m.label));
    }));
}
