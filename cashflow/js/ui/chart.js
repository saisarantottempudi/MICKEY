// Forecast line chart. Geometry helpers are pure (unit-tested); forecastChart() builds the DOM.
// The SVG stretches to its box (preserveAspectRatio="none", non-scaling strokes); markers and labels
// are HTML positioned in percentages so they never distort.
import { h } from './dom.js';

export const VIEW_W = 320;
export const VIEW_H = 140;
const PAD_TOP = 10;
const PAD_BOTTOM = 6;

/**
 * Map forecast points to viewBox coordinates. Never returns NaN (flat or empty input is fine).
 * Y-domain rule:
 * - 0 is included only when the data reaches it or comes close (lowest <= 0, or lowest < 40% of max);
 *   then the zero line is drawn. Otherwise the domain is [lowest, max] padded 10%, so a balance that
 *   moves between e.g. 9k and 11k uses the full height instead of hugging the top.
 * - A buffer > 0 is pulled into the domain when it is inside or near the data (within half the data
 *   span below the lowest point, or above it); a buffer far below the data is simply off-chart.
 * Returns zeroY/bufferY as null when that line is outside the domain.
 */
export function chartGeometry(points, { buffer = 0, width = VIEW_W, height = VIEW_H } = {}) {
  const vals = points.length ? points.map((p) => p.balance) : [0];
  const lowest = Math.min(...vals);
  const max = Math.max(...vals);
  const includeZero = lowest <= 0 || lowest < 0.4 * max;

  let lo = includeZero ? Math.min(0, lowest) : lowest;
  let hi = includeZero ? Math.max(0, max) : max;
  const dataSpan = hi - lo;
  if (buffer > 0) {
    if (buffer >= lo) hi = Math.max(hi, buffer);
    else if (lo - buffer <= Math.max(dataSpan, Math.abs(lo) * 0.1) * 0.5) lo = buffer;
  }
  if (hi === lo) {
    const pad = Math.abs(hi) * 0.1 || 100;
    hi += pad;
    if (!includeZero || lo < 0) lo -= pad;
  }
  const span = hi - lo;
  hi += span * 0.1;
  // Keep 0 as the floor when the data never goes below it; otherwise pad below too.
  if (!(includeZero && lo === 0)) lo -= span * 0.1;

  const y = (v) => PAD_TOP + (1 - (v - lo) / (hi - lo)) * (height - PAD_TOP - PAD_BOTTOM);
  const n = points.length;
  const x = (i) => (n <= 1 ? 0 : (i / (n - 1)) * width);
  const xy = points.map((p, i) => [x(i), y(p.balance)]);
  let lowIdx = 0;
  points.forEach((p, i) => { if (p.balance < points[lowIdx].balance) lowIdx = i; });

  const inDomain = (v) => v >= lo && v <= hi;
  const zeroY = inDomain(0) ? y(0) : null;
  const showBuffer = buffer > 0 && buffer > lo;
  const bufferY = showBuffer ? y(Math.min(buffer, hi)) : null;
  // The band covers "below the buffer": down to the zero line, or the bottom of the plot.
  const bandBottom = showBuffer ? (zeroY ?? height) : null;
  return { xy, y, lo, hi, zeroY, bufferY, bandBottom, lowIdx, width, height };
}

/** Where to put the lowest-point label so it stays inside the plot: horizontal anchor and side. */
export function lowLabelPlacement(xFrac, yFrac) {
  const align = xFrac < 0.15 ? 'start' : xFrac > 0.85 ? 'end' : 'center';
  const side = yFrac < 0.35 ? 'below' : 'above';
  return { align, side };
}

const r = (v) => Math.round(v * 100) / 100;

/** Smooth path through points with monotone cubic interpolation (no overshoot past the data). */
export function monotonePath(xy) {
  const n = xy.length;
  if (n === 0) return '';
  if (n === 1) return `M${r(xy[0][0])},${r(xy[0][1])}`;
  const dx = []; const m = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = xy[i + 1][0] - xy[i][0];
    m[i] = dx[i] === 0 ? 0 : (xy[i + 1][1] - xy[i][1]) / dx[i];
  }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  t[n - 1] = m[n - 2];
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i]; const b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${r(xy[0][0])},${r(xy[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = xy[i]; const [x1, y1] = xy[i + 1];
    const c = dx[i] / 3;
    d += `C${r(x0 + c)},${r(y0 + t[i] * c)},${r(x1 - c)},${r(y1 - t[i + 1] * c)},${r(x1)},${r(y1)}`;
  }
  return d;
}

/**
 * forecastChart({points, buffer, label, xLabels:[{at:0..1, text}], lowLabel})
 * Returns a figure element with role="img" and the given aria-label. lowLabel is the formatted
 * lowest value drawn next to the marker (the aria-label carries the same information).
 */
export function forecastChart({ points, buffer = 0, label, xLabels = [], lowLabel = '' }) {
  const g = chartGeometry(points, { buffer });
  const line = monotonePath(g.xy);
  const area = line ? `${line}L${VIEW_W},${VIEW_H}L0,${VIEW_H}Z` : '';
  const low = g.xy[g.lowIdx] ?? [0, VIEW_H];
  const pct = (v, total) => `${(v / total) * 100}%`;
  const below = points[g.lowIdx]?.balance < 0;
  const place = lowLabelPlacement(low[0] / VIEW_W, low[1] / VIEW_H);

  const svg = h('svg', {
    class: 'chart-svg', viewBox: `0 0 ${VIEW_W} ${VIEW_H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false',
  },
  h('defs', null,
    h('linearGradient', { id: 'fc-fill', x1: '0', y1: '0', x2: '0', y2: '1' },
      h('stop', { offset: '0%', class: 'chart-fill-top' }),
      h('stop', { offset: '100%', class: 'chart-fill-bottom' }))),
  g.bufferY != null && h('rect', { class: 'chart-buffer', x: 0, y: g.bufferY, width: VIEW_W, height: Math.max(0, g.bandBottom - g.bufferY) }),
  area && h('path', { class: 'chart-area', d: area, fill: 'url(#fc-fill)' }),
  g.zeroY != null && h('line', { class: 'chart-zero', x1: 0, x2: VIEW_W, y1: g.zeroY, y2: g.zeroY, 'vector-effect': 'non-scaling-stroke' }),
  line && h('path', { class: 'chart-line', d: line, 'vector-effect': 'non-scaling-stroke' }));

  return h('figure', { class: 'chart', role: 'img', 'aria-label': label },
    h('div', { class: 'chart-plot' },
      svg,
      g.bufferY != null && h('span', { class: 'chart-tag chart-tag-buffer', style: { top: pct(g.bufferY, VIEW_H) }, 'aria-hidden': 'true' }, 'Buffer'),
      g.zeroY != null && h('span', { class: 'chart-tag chart-tag-zero', style: { top: pct(g.zeroY, VIEW_H) }, 'aria-hidden': 'true' }, '0'),
      h('span', {
        class: ['chart-low', below && 'is-below'], 'aria-hidden': 'true',
        style: { left: pct(low[0], VIEW_W), top: pct(low[1], VIEW_H) },
      }),
      lowLabel && h('span', {
        class: ['chart-low-label', `is-${place.align}`, `is-side-${place.side}`, below && 'is-negative'], 'aria-hidden': 'true',
        style: { left: pct(low[0], VIEW_W), top: pct(low[1], VIEW_H) },
      }, lowLabel)),
    h('div', { class: 'chart-x', 'aria-hidden': 'true' },
      xLabels.map((l) => h('span', { style: { left: `${l.at * 100}%` }, class: l.at === 0 ? 'is-start' : l.at === 1 ? 'is-end' : '' }, l.text))));
}
