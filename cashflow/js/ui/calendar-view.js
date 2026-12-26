// Calendar view of a board: a month grid from 768px, a list of the week on phones. Choosing a day adds a
// task on it. The day in use lives in the board's session (session.calDate, memory only; unset = today) and
// decides the month or week shown, so turning a tablet or phone keeps the place.
import { h, icon, openSheet, announce, readyAnnouncer } from './dom.js';
import { filteredView } from './filter-bar.js';
import { monthGrid, weekList, unscheduled, moveDay, inRange } from './calendar-vm.js';
import { labelChip, labelsOf } from './task-card.js';
import { priorityMark } from './task-actions.js';
import { openTaskSheet } from './task-sheet.js';
import { openCalendarFileSheet } from './calendar-file.js';
import { refocusOpener } from './entry-sheet-parts.js';
import { PRIORITY_NAMES, plural } from './todos-text.js';
import { isOverdue } from '../todos.js';
import { addDays, addMonths } from '../format.js';

const SLOTS = 3; // lines in a day of the grid: three tasks, or two and "+k more"
const UNDATED = 8;

export const calendarView = (ctx, current) => filteredView(ctx, current.id, (tasks, info) => calendar(ctx, tasks, info));

// One listener for the page's life; it redraws whichever calendar is on screen.
const media = () => matchMedia('(min-width: 768px)');
let onScreen = null; // {host, paint}
let watching = false;
function watchWidth() {
  if (watching) return;
  watching = true;
  media().addEventListener?.('change', () => { if (onScreen?.host.isConnected) onScreen.paint(); });
}

function calendar(ctx, tasks, info) {
  const { store, today } = ctx;
  const { board, session, total, clear } = info;
  const host = h('div', { class: 'cal' });
  let wide = true;
  const dateNow = () => session.calDate ?? today;
  const focusId = (id) => document.getElementById(id)?.focus({ preventScroll: true });
  const add = (due) => openTaskSheet(ctx, { boardId: board.id, defaults: { due } });

  // ---- moving
  /** Show the period date is in. date null: today, and it stays today tomorrow. */
  function show(date) {
    if (date !== null && !inRange(date)) return;
    session.calDate = date;
    paint();
    announce(host.querySelector('#cal-title').textContent);
  }
  const stepped = (n) => (wide ? addMonths(dateNow(), n) : addDays(dateNow(), 7 * n));

  /** The one day Tab stops at; Tab then goes on to that day's own tasks. */
  function setStop(date) {
    for (const cell of host.querySelectorAll('[role="gridcell"]')) {
      const at = cell.getAttribute('data-date') === date ? '0' : '-1';
      for (const el of [cell, ...cell.querySelectorAll('button')]) el.setAttribute('tabindex', at);
    }
  }
  const inMonth = (date) => date.slice(0, 7) === dateNow().slice(0, 7);
  function goTo(date) {
    if (!inRange(date)) return;
    const near = inMonth(date);
    session.calDate = date;
    if (near) setStop(date); else paint();
    document.getElementById(`day-${date}`)?.focus();
  }
  const cellOf = (e) => e.target.closest('[role="gridcell"]');
  function onKeydown(e) {
    const cell = cellOf(e);
    if (!cell || e.altKey || e.ctrlKey || e.metaKey) return;
    const date = cell.getAttribute('data-date');
    if (e.target === cell && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); add(date); return; }
    const to = moveDay(date, e.key);
    if (to) { e.preventDefault(); goTo(to); }
  }
  function onClick(e) {
    const cell = cellOf(e);
    if (!cell || e.target.closest('button')) return;
    cell.focus({ preventScroll: true });
    add(cell.getAttribute('data-date'));
  }
  function onFocusin(e) {
    const date = cellOf(e)?.getAttribute('data-date');
    if (!date) return;
    if (inMonth(date)) session.calDate = date;
    setStop(date);
  }

  // ---- a task
  const flagOf = (t) => (t.doneAt ? 'Done' : isOverdue(t, today) ? 'Overdue' : null);
  const taskButton = (t, cls, props, ...more) => h('button', {
    type: 'button', class: [cls, 'task-open', t.doneAt && 'is-done', isOverdue(t, today) && 'is-late'], 'aria-haspopup': 'dialog', onClick: () => openTaskSheet(ctx, { taskId: t.id }), ...props,
  },
  (flagOf(t) || t.dueTime) && h('span', { class: 'cal-when' }, flagOf(t) && h('span', { class: 'cal-flag' }, `${flagOf(t)} `), t.dueTime && h('span', { class: 'cal-time' }, `${t.dueTime} `)),
  h('span', { class: 'task-title' }, t.title), more);
  /** A task on a line of its own, where there is room for its details. */
  function line(t, props) {
    const labels = labelsOf(t, board);
    return h('li', null, taskButton(t, 'cal-line', props, (t.priority !== 'none' || labels.length > 0) && h('span', { class: 'task-meta' },
      t.priority !== 'none' && priorityMark(t.priority, PRIORITY_NAMES[t.priority]), labels.map(labelChip))));
  }

  // ---- month
  function openDay(d) {
    const opener = document.activeElement;
    let close = () => {};
    // The day itself is what focus comes back to: it is still there whatever happens to the task.
    const then = (run) => () => { close(); focusId(`day-${d.date}`); run(); };
    close = openSheet(h('div', { class: 'cal-sheet' },
      h('ul', { class: 'cal-lines' }, d.tasks.map((t) => line(t, { onClick: then(() => openTaskSheet(ctx, { taskId: t.id })) }))),
      h('button', { type: 'button', class: 'btn', onClick: then(() => add(d.date)) }, icon('plus', { size: 18 }), 'Add a task')),
    { title: d.title, onClose: refocusOpener(opener) });
  }
  function month() {
    const g = monthGrid(today, tasks, { month: dateNow().slice(0, 7) });
    const cell = (d) => {
      const tabindex = d.date === dateNow() ? '0' : '-1';
      const fits = d.tasks.length <= SLOTS ? d.tasks : d.tasks.slice(0, SLOTS - 1);
      const rest = d.tasks.length - fits.length;
      return h('div', { role: 'gridcell', id: `day-${d.date}`, class: ['cal-cell', !d.inMonth && 'is-outside', d.isToday && 'is-today'], 'data-date': d.date, tabindex, 'aria-label': d.label, 'aria-current': d.isToday ? 'date' : null },
        h('span', { class: 'cal-num', 'aria-hidden': 'true' }, d.day),
        fits.map((t) => taskButton(t, 'cal-chip', { id: `open-${t.id}`, tabindex })),
        rest > 0 && h('button', { type: 'button', id: `more-${d.date}`, class: 'cal-more', tabindex, 'aria-haspopup': 'dialog', 'aria-label': `+${rest} more. Show all ${d.tasks.length} on ${d.title}`, onClick: () => openDay(d) }, `+${rest} more`));
    };
    return [g.label, [
      h('p', { id: 'cal-help', class: 'visually-hidden' }, 'Arrow keys move between days, Page Up and Page Down between months. Enter adds a task on the day, Tab goes to its tasks.'),
      h('div', { role: 'grid', class: 'cal-grid', 'aria-labelledby': 'cal-title', 'aria-describedby': 'cal-help', onKeydown, onClick, onFocusin },
        h('div', { role: 'row', class: 'cal-heads' }, g.weekdays.map((d) => h('div', { role: 'columnheader' }, h('span', { 'aria-hidden': 'true' }, d.short), h('span', { class: 'visually-hidden' }, d.long)))),
        g.weeks.map((w) => h('div', { role: 'row', class: 'cal-week' }, w.map(cell)))),
    ]];
  }

  // ---- week
  function week() {
    const w = weekList(today, tasks, { date: dateNow() });
    return [w.label, h('ul', { class: 'cal-days' }, w.days.map((d) => h('li', { class: ['cal-day', d.isToday && 'is-today'] },
      h('h3', null, h('button', { type: 'button', id: `day-${d.date}`, class: 'cal-day-add', 'aria-label': `${d.label}. Add a task`, 'aria-haspopup': 'dialog', 'aria-current': d.isToday ? 'date' : null, onClick: () => { session.calDate = d.date; add(d.date); } },
        h('span', { class: 'cal-num' }, d.day), h('span', { class: 'cal-word' }, d.isToday ? `${d.weekday}, today` : d.weekday), icon('plus', { size: 20 }))),
      d.tasks.length > 0 && h('ul', { class: 'cal-lines' }, d.tasks.map((t) => line(t, { id: `open-${t.id}` }))))))];
  }

  // ---- the rest
  function undated() {
    const list = unscheduled(tasks);
    if (!list.length) return null;
    const cut = list.length > UNDATED && !session.calAll;
    const flip = () => { session.calAll = !session.calAll; paint(); };
    return h('section', { class: 'cal-undated', 'aria-labelledby': 'cal-undated' },
      h('h3', { id: 'cal-undated' }, 'Unscheduled ', h('span', { class: 'col-count' }, list.length)),
      h('ul', { class: 'cal-strip' }, (cut ? list.slice(0, UNDATED) : list).map((t) => h('li', null, taskButton(t, 'cal-chip', { id: `open-${t.id}` })))),
      list.length > UNDATED && h('button', { type: 'button', id: 'cal-all', class: 'btn-link', onClick: flip }, cut ? `Show all ${list.length}` : 'Show fewer'));
  }

  function paint() {
    const active = host.contains(document.activeElement) ? document.activeElement.id : null;
    wide = media().matches;
    const unit = wide ? 'month' : 'week';
    const [label, body] = wide ? month() : week();
    const nav = (id, name, cls, n) => {
      const b = h('button', { type: 'button', id, class: ['icon-btn', cls], 'aria-label': `${name} ${unit}`, onClick: () => show(stepped(n)) }, icon('chevron'));
      b.disabled = !inRange(stepped(n)); // the first and last period a date can say
      return b;
    };
    host.replaceChildren(...[
      h('div', { class: 'cal-bar' },
        h('h2', { id: 'cal-title', class: 'cal-title' }, label),
        h('div', { class: 'cal-nav', role: 'group', 'aria-label': `Change ${unit}` },
          nav('cal-prev', 'Previous', 'is-prev', -1),
          h('button', { type: 'button', id: 'cal-today', class: 'btn', onClick: () => show(null) }, 'Today'),
          nav('cal-next', 'Next', null, 1)),
        h('button', { type: 'button', id: 'cal-file', class: 'btn', 'aria-haspopup': 'dialog', onClick: () => openCalendarFileSheet(store, board.id) }, icon('calendar', { size: 18 }), 'Download .ics')),
      !tasks.length && total > 0 && h('div', { class: 'cal-none' }, h('p', null, 'No tasks match the filters.'), h('button', { type: 'button', class: 'btn', onClick: clear }, 'Clear all filters')),
      ...[body].flat(),
      undated(),
    ].filter(Boolean));
    if (active) focusId(document.getElementById(active)?.disabled ? 'cal-today' : active);
  }

  readyAnnouncer();
  watchWidth();
  paint();
  onScreen = { host, paint };
  return host;
}
