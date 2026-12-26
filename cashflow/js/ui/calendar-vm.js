// Month and week view-models for a board's calendar. Pure: no DOM, no clock; dates are ISO strings and all
// maths is in UTC (js/format.js), so the time zone never shifts a day. Tasks must be settled (store.listTasks).
import { PRIORITIES, compareOrder, isOverdue } from '../todos.js';
import { addDays, addMonths, isIsoDate } from '../format.js';
import { plural } from './todos-text.js';

export const MONDAY = 1; // weekStartsOn: 0 Sunday, 1 Monday

// Days the calendar goes to: every week it can then show is made of dates with a four-digit year.
export const FIRST_DAY = '1000-02-01';
export const LAST_DAY = '9999-11-30';
export const inRange = (date) => isIsoDate(date) && date >= FIRST_DAY && date <= LAST_DAY;
const clamp = (date) => (date < FIRST_DAY ? FIRST_DAY : date > LAST_DAY ? LAST_DAY : date);

const formats = new Map(); // a month asks for over a hundred dates, and making a format is the slow part
function fmt(iso, o) {
  const key = JSON.stringify(o);
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }));
  return formats.get(key).format(new Date(`${iso}T00:00:00Z`));
}
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const weekStart = (iso, weekStartsOn) => addDays(iso, -((weekday(iso) - weekStartsOn + 7) % 7));
const longDate = (iso) => `${fmt(iso, { weekday: 'long' })} ${fmt(iso, { day: 'numeric', month: 'long', year: 'numeric' })}`;

// Open before done, then timed tasks by time, then the rest by priority and board order.
const inDay = (a, b) => Number(!!a.doneAt) - Number(!!b.doneAt) || cmp(a.dueTime ?? '~', b.dueTime ?? '~')
  || PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) || compareOrder(a, b);

function byDate(tasks) {
  const out = new Map();
  for (const t of tasks) if (t.due) { if (!out.has(t.due)) out.set(t.due, []); out.get(t.due).push(t); }
  for (const list of out.values()) list.sort(inDay);
  return out;
}

/** {date, day, weekday, title, isToday, tasks, label}: label is the whole day in words, for screen readers. */
function dayVm(date, todayIso, dated) {
  const tasks = dated.get(date) ?? [];
  const late = tasks.filter((t) => isOverdue(t, todayIso)).length;
  const isToday = date === todayIso;
  const title = longDate(date);
  return {
    date, day: Number(date.slice(8)), weekday: fmt(date, { weekday: 'short' }), title, isToday, tasks,
    label: [title, isToday && 'today', tasks.length ? plural(tasks.length, 'task') : 'no tasks', late && `${late} overdue`].filter(Boolean).join(', '),
  };
}

/** The month (YYYY-MM, else today's) as whole weeks: {month, label, weekdays: [{short, long}], weeks: [[day + inMonth]]}. */
export function monthGrid(todayIso, tasks, { weekStartsOn = MONDAY, month: asked = todayIso.slice(0, 7) } = {}) {
  const month = clamp(`${asked}-01`).slice(0, 7);
  const first = `${month}-01`;
  const next = addMonths(first, 1);
  const dated = byDate(tasks);
  const weeks = [];
  for (let from = weekStart(first, weekStartsOn); from < next; from = addDays(from, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => { const d = addDays(from, i); return { ...dayVm(d, todayIso, dated), inMonth: d.slice(0, 7) === month }; }));
  }
  return {
    month, label: fmt(first, { month: 'long', year: 'numeric' }), weeks,
    weekdays: weeks[0].map(({ date }) => ({ short: fmt(date, { weekday: 'short' }), long: fmt(date, { weekday: 'long' }) })),
  };
}

/** The week that holds date (else today): {label, days: seven days}. */
export function weekList(todayIso, tasks, { weekStartsOn = MONDAY, date = todayIso } = {}) {
  const from = weekStart(clamp(date), weekStartsOn);
  const to = addDays(from, 6);
  const dated = byDate(tasks);
  const start = { day: 'numeric', ...(from.slice(0, 7) === to.slice(0, 7) ? {} : { month: 'long' }), ...(from.slice(0, 4) === to.slice(0, 4) ? {} : { year: 'numeric' }) };
  return {
    label: `${fmt(from, start)} to ${fmt(to, { day: 'numeric', month: 'long', year: 'numeric' })}`,
    days: Array.from({ length: 7 }, (_, i) => dayVm(addDays(from, i), todayIso, dated)),
  };
}

/** Tasks without a date, open ones first, in board order. */
export const unscheduled = (tasks) => tasks.filter((t) => !t.due).sort((a, b) => Number(!!a.doneAt) - Number(!!b.doneAt) || compareOrder(a, b));

/** The day a key moves to from date in the month grid, or null for any other key. */
export function moveDay(date, key, { weekStartsOn = MONDAY } = {}) {
  const from = weekStart(date, weekStartsOn);
  switch (key) {
    case 'ArrowLeft': return addDays(date, -1);
    case 'ArrowRight': return addDays(date, 1);
    case 'ArrowUp': return addDays(date, -7);
    case 'ArrowDown': return addDays(date, 7);
    case 'Home': return from;
    case 'End': return addDays(from, 6);
    case 'PageUp': return addMonths(date, -1);
    case 'PageDown': return addMonths(date, 1);
    default: return null;
  }
}
