// 12-week x 7-day habit heatmap. Each state has its own PATTERN, not just a colour: done = filled,
// missed = hollow with a cross-hatch, off = a small dot, in progress = an outlined ring, future =
// blank. The grid is one role=img with a text summary; a visually hidden table lists every day for
// screen readers; each cell has a title for pointer hover.
import { h } from './dom.js';

export const STATE_TEXT = { done: 'Done', missed: 'Missed', off: 'Off', future: 'Not yet', 'in-progress': 'Today, in progress' };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const fmt = (iso, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T00:00:00Z`));
const dayLabel = (iso) => fmt(iso, { weekday: 'short', day: 'numeric', month: 'short' });

/** last84: [{date, state}] Monday-aligned, oldest first. label: the accessible summary. */
export function heatmap(last84, label, { compact = false } = {}) {
  const weeks = [];
  for (let i = 0; i < last84.length; i += 7) weeks.push(last84.slice(i, i + 7));
  // Month names above the first week that starts in a new month.
  let lastMonth = '';
  const months = weeks.map((w) => {
    const m = w[0].date.slice(0, 7);
    if (m === lastMonth) return '';
    lastMonth = m;
    return fmt(w[0].date, { month: 'short' });
  });
  const grid = h('div', { class: ['heatmap', compact && 'is-compact'], role: 'img', 'aria-label': label },
    h('div', { class: 'heat-months', 'aria-hidden': 'true' }, months.map((m) => h('span', null, m))),
    h('div', { class: 'heat-body', 'aria-hidden': 'true' },
      h('div', { class: 'heat-days' }, DAYS.map((d, i) => h('span', null, i % 2 === 0 ? d.slice(0, 1) : ''))),
      h('div', { class: 'heat-grid' }, weeks.map((w) => h('div', { class: 'heat-week' },
        w.map((c) => h('span', { class: `heat-cell is-${c.state}`, title: `${dayLabel(c.date)}: ${STATE_TEXT[c.state]}` })))))));
  // The hidden table sits in a 1px clipped box: a table itself ignores width and would widen the page.
  const table = h('table', null,
    h('caption', null, label),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Week of'), DAYS.map((d) => h('th', { scope: 'col' }, d)))),
    h('tbody', null, weeks.map((w) => h('tr', null,
      h('th', { scope: 'row' }, fmt(w[0].date, { day: 'numeric', month: 'short' })),
      w.map((c) => h('td', null, STATE_TEXT[c.state]))))));
  return h('div', { class: 'heatmap-wrap' }, grid, h('div', { class: 'visually-hidden' }, table));
}

/** Pattern key (decorative: the table and summary carry the meaning). */
export function heatLegend() {
  return h('ul', { class: 'heat-legend', 'aria-hidden': 'true' },
    ['done', 'missed', 'off', 'in-progress'].map((s) => h('li', null, h('span', { class: `heat-cell is-${s}` }), STATE_TEXT[s].replace('Today, in progress', 'Today'))));
}
