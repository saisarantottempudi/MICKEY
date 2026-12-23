// Habits screen + Home card view-models and add/edit form validation. Pure: no DOM.
import { habitStats, habitData, todayHabits, isScheduledDay, compareHabitNames } from '../habits.js';
import { HABIT_ICONS, HABIT_NAME_MAX, HABIT_TEMPLATES, CURRENCIES } from '../models.js';
import { categoryLabel } from '../categories.js';
import { addDays, formatMoney, isIsoDate, parseAmount, symbolMismatch, looksCommaDecimal, COMMA_DECIMAL_MESSAGE } from '../format.js';

/** Titles and one-line descriptions for the type picker; `fields` says what the form asks for. */
export const TEMPLATE_INFO = Object.freeze({
  no_spend_day: { title: 'No-spend day', description: 'Done on days you record no spending.', fields: [] },
  log_daily: { title: 'Log every day', description: 'Done on days you record at least one entry.', fields: [] },
  weekly_spend_under: { title: 'Weekly spending limit', description: 'Spend at most an amount each week, overall or in one category.', fields: ['amount', 'category'] },
  category_limit_per_week: { title: 'Category limit', description: 'Spend in one category at most a few times a week.', fields: ['category', 'maxCount'] },
  save_monthly: { title: 'Save every month', description: 'Grow savings, pots or deposits by an amount each month (net).', fields: ['amount'] },
  no_new_paylater_month: { title: 'No new pay-later', description: 'A month without opening a new pay-later account.', fields: [] },
});

/** Empty-state suggestions; each opens the add sheet prefilled. */
export const STARTERS = Object.freeze([
  { name: 'Daily walk', icon: 'walk', kind: 'manual', scheduleType: 'daily', hint: 'Tick it off each day you walk.' },
  { name: 'No-spend day', icon: 'coin', kind: 'auto', template: 'no_spend_day', hint: 'Counts itself from what you record.' },
  { name: 'Save every month', icon: 'leaf', kind: 'auto', template: 'save_monthly', hint: 'Set an amount to move into savings.' },
]);

const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const UNIT_WORD = { day: 'day', week: 'week', month: 'month' };
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function scheduleText(habit, settings) {
  if (habit.kind === 'manual') {
    const s = habit.schedule ?? {};
    if (s.type === 'perWeek') return `${cap(times(s.times))} a week`;
    if (s.type === 'weekdays') {
      const days = [...(s.days ?? [])].sort((a, b) => a - b);
      if (days.join() === '0,1,2,3,4') return 'Weekdays';
      if (days.join() === '5,6') return 'Weekends';
      if (days.length === 7) return 'Every day';
      return days.map((d) => DAY_SHORT[d]).join(', ');
    }
    return 'Every day';
  }
  const p = habit.rule?.params ?? {};
  const cat = (id) => categoryLabel(settings, 'spend', id);
  switch (habit.rule?.template) {
    case 'no_spend_day': return 'Days with no spending';
    case 'log_daily': return 'Record something every day';
    case 'weekly_spend_under': return `Spend at most ${formatMoney(p.amount, p.currency)} a week${p.categoryId ? ` on ${cat(p.categoryId)}` : ''}`;
    case 'category_limit_per_week': return p.maxCount === 0 ? `No ${cat(p.categoryId)} spending each week` : `${cat(p.categoryId)} at most ${p.maxCount} ${p.maxCount === 1 ? 'time' : 'times'} a week`;
    case 'save_monthly': return `Save ${formatMoney(p.amount, p.currency)} every month`;
    case 'no_new_paylater_month': return 'No new pay-later plans each month';
    default: return 'Money habit';
  }
}

export const streakText = (n, unit) => (n > 0 ? `${n}-${UNIT_WORD[unit] ?? 'day'} streak` : 'No streak yet');
const LIMIT_TYPES = new Set(['no_spend_day', 'weekly_spend_under', 'category_limit_per_week', 'no_new_paylater_month']);

/**
 * Today's status for a habit: {label, tone: 'done'|'missed'|'progress'|'off', detail}. Manual: Done /
 * Not yet / Rest day; auto: Done, On track (a limit not broken yet), In progress, Missed.
 */
export function statusFor(habit, stats) {
  const d = stats.doneToday;
  const c = stats.current;
  const p = habit.rule?.params ?? {};
  const period = stats.periodUnit === 'month' ? 'this month' : 'this week';
  let detail = '';
  if (habit.kind === 'manual' && c) detail = `${c.value} of ${c.target} ${period}`;
  else if (c && habit.rule?.template === 'weekly_spend_under') detail = `${formatMoney(c.value, p.currency)} of ${formatMoney(c.target, p.currency)} spent ${period}`;
  else if (c && habit.rule?.template === 'save_monthly') detail = `${formatMoney(c.value, p.currency)} of ${formatMoney(c.target, p.currency)} saved ${period} (net)`;
  else if (c && habit.rule?.template === 'category_limit_per_week') detail = `${c.value} of ${c.target} allowed ${period}`;
  if (d === 'off') return { label: habit.kind === 'manual' ? 'Rest day' : 'Not started', tone: 'off', detail };
  if (d === true) return { label: 'Done', tone: 'done', detail };
  if (d === false) return { label: 'Missed', tone: 'missed', detail };
  if (habit.kind === 'manual') return { label: c ? 'In progress' : 'Not yet', tone: 'progress', detail };
  return { label: LIMIT_TYPES.has(habit.rule?.template) ? 'On track' : 'In progress', tone: 'progress', detail };
}

/** Text alternative for the 12-week heatmap. */
export function heatmapSummary(stats) {
  const n = { done: 0, missed: 0, off: 0 };
  // Week/month habits are judged per period, so count periods, not the days that show them.
  const byPeriod = stats.periodUnit !== 'day' && Array.isArray(stats.periods84);
  for (const c of byPeriod ? stats.periods84 : stats.last84) if (c.state in n) n[c.state]++;
  const unit = byPeriod ? ` ${UNIT_WORD[stats.periodUnit]}${n.done === 1 ? '' : 's'}` : '';
  return `${n.done}${unit} done, ${n.missed} missed, ${n.off} off. ${cap(streakText(stats.currentStreak, stats.periodUnit))}.`;
}

const pct = (x) => `${Math.round(Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0)) * 100)}%`;

export function habitCard(habit, stats, settings) {
  return {
    id: habit.id, name: habit.name, icon: habit.icon, kind: habit.kind, archived: !!habit.archived,
    kindLabel: habit.kind === 'auto' ? 'Auto' : 'Manual',
    scheduleText: scheduleText(habit, settings),
    stats,
    status: statusFor(habit, stats),
    streakText: streakText(stats.currentStreak, stats.periodUnit),
    bestText: stats.bestStreak > 0 ? `Best: ${stats.bestStreak} ${UNIT_WORD[stats.periodUnit]}${stats.bestStreak === 1 ? '' : 's'}` : 'No best yet',
    completionText: pct(stats.completion30),
    completionKnown: stats.completion30Days > 0,
    heatmapLabel: `${habit.name}, last 12 weeks: ${heatmapSummary(stats)}`,
  };
}

/** Habits screen. opts.showArchived includes archived habits. */
export function habitsViewModel(state, todayIso, { showArchived = false } = {}) {
  const live = (state.habits ?? []).filter((h) => h && !h.deletedAt);
  const data = habitData(state);
  const cards = live.filter((h) => showArchived || !h.archived).sort(compareHabitNames)
    .map((h) => habitCard(h, habitStats(h, data, todayIso), state.settings));
  return { isEmpty: live.length === 0, cards, archivedCount: live.filter((h) => h.archived).length };
}

/** Home card: habits relevant today. hasHabits: any live unarchived habit at all. */
export function homeHabitsVm(state, todayIso) {
  const hasHabits = (state.habits ?? []).some((h) => h && !h.deletedAt && !h.archived);
  const items = hasHabits ? todayHabits(state, todayIso).map(({ habit, stats }) => ({
    id: habit.id, name: habit.name, icon: habit.icon, kind: habit.kind, ticked: stats.tickedToday,
    status: statusFor(habit, stats), streakText: streakText(stats.currentStreak, stats.periodUnit),
  })) : [];
  return { items, hasHabits };
}

export const EDITABLE_DAYS = 14;
/** The days a manual habit's ticks can be changed (today and the 13 before), newest first. */
export function editableDays(habit, logs, todayIso) {
  const ticked = new Set((logs ?? []).filter((l) => l && !l.deletedAt && l.habitId === habit.id).map((l) => l.date));
  return Array.from({ length: EDITABLE_DAYS }, (_, i) => {
    const date = addDays(todayIso, -i);
    return { date, ticked: ticked.has(date), editable: date >= habit.startDate && isScheduledDay(habit, date) };
  });
}

const fail = (message, field) => Object.assign(new Error(message), { field });
function amountOf(text, currency) {
  const t = String(text ?? '').trim();
  if (!t) throw fail('Enter an amount', 'amount');
  const mismatch = symbolMismatch(t, currency);
  if (mismatch) throw fail(mismatch, 'amount');
  if (looksCommaDecimal(t)) throw fail(COMMA_DECIMAL_MESSAGE, 'amount');
  try { return parseAmount(t); } catch { throw fail('Enter an amount above zero, e.g. 50 or 49.99', 'amount'); }
}
const wholeIn = (text, lo, hi) => {
  const t = String(text ?? '').trim();
  return /^\d{1,2}$/.test(t) && Number(t) >= lo && Number(t) <= hi ? Number(t) : null;
};

/**
 * Validate the add/edit form. Returns the habit fields (no id/timestamps) or throws Error(message)
 * with .field. editingId: the habit being edited (its own name doesn't clash).
 */
export function habitFromForm(f, state, todayIso, editingId = null) {
  const name = String(f.name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw fail('Enter a name', 'name');
  if (name.length > HABIT_NAME_MAX) throw fail(`Use ${HABIT_NAME_MAX} characters or fewer`, 'name');
  // Only a NEW clash is refused: keeping the edited habit's own stored name (any case) is fine even
  // if another live habit shares it (possible after a sync or demo load).
  const own = editingId != null ? (state.habits ?? []).find((h) => h && h.id === editingId) : null;
  const keepsOwn = !!own && String(own.name ?? '').trim().toLowerCase() === name.toLowerCase();
  const clash = keepsOwn ? null : (state.habits ?? []).find((h) => h && !h.deletedAt && h.id !== editingId && h.name.trim().toLowerCase() === name.toLowerCase());
  if (clash) throw fail(`There’s already a habit called ${clash.name}`, 'name');
  if (!HABIT_ICONS.includes(f.icon)) throw fail('Pick an icon', 'icon');
  const startDate = f.startDate || todayIso;
  if (!isIsoDate(startDate)) throw fail('Enter a real start date', 'startDate');
  const base = { kind: f.kind, name, icon: f.icon, startDate };
  if (f.kind === 'manual') {
    if (f.scheduleType === 'weekdays') {
      const days = [...new Set(f.days ?? [])].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
      if (!days.length) throw fail('Pick at least one day', 'days');
      return { ...base, schedule: { type: 'weekdays', days } };
    }
    if (f.scheduleType === 'perWeek') {
      const n = wholeIn(f.times, 1, 7);
      if (n == null) throw fail('Times a week must be 1 to 7', 'times');
      return { ...base, schedule: { type: 'perWeek', times: n } };
    }
    return { ...base, schedule: { type: 'daily' } };
  }
  if (f.kind !== 'auto' || !HABIT_TEMPLATES.includes(f.template)) throw fail('Pick a money habit', 'template');
  const fields = TEMPLATE_INFO[f.template].fields;
  const params = {};
  if (fields.includes('amount')) {
    if (!CURRENCIES.includes(f.currency)) throw fail('Choose pounds or rupees', 'currency');
    params.amount = amountOf(f.amountText, f.currency);
    params.currency = f.currency;
  }
  if (fields.includes('maxCount')) {
    if (!f.categoryId) throw fail('Pick a category', 'category');
    params.categoryId = f.categoryId;
    const n = wholeIn(f.maxCountText, 0, 99);
    if (n == null) throw fail('Enter how many times a week: 0 to 99', 'maxCount');
    params.maxCount = n;
  } else if (fields.includes('category') && f.categoryId) params.categoryId = f.categoryId;
  return { ...base, rule: { template: f.template, params } };
}
