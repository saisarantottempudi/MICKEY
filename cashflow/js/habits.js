// Habit logic. Pure: no DOM, no I/O, no clock (today is always passed in), timezone-free ISO date math.
//
// A habit is {id, name, icon, kind: 'manual'|'auto', startDate, archived?, schedule?, rule?}.
//   manual: the user ticks days. Ticks are habitLogs records {id: `${habitId}:${date}`, habitId, date};
//           unticking tombstones the log. schedule: {type:'daily'} | {type:'weekdays', days:[0..6]}
//           (0 = Monday) | {type:'perWeek', times: 1..7}.
//   auto:   rule {template, params}, judged from entries on the fly (never stored as logs).
//
// STREAK RULES (each is pinned by tests/habits.test.js)
//   - A habit has a period unit: 'day' (daily / weekdays / no_spend_day / log_daily), 'week' (perWeek,
//     weekly_spend_under, category_limit_per_week; weeks start on Monday) or 'month' (save_monthly,
//     no_new_paylater_month; calendar months).
//   - Every period is done, missed, off (not scheduled, or before startDate), in-progress (the current
//     period, still open) or future. The streak counts consecutive done periods back from now: off
//     periods are skipped (they neither break nor extend it) and the current in-progress period is
//     skipped too, so today not yet done never breaks a day streak until the day ends.
//   - The current period is 'missed' early only when it can no longer be done: a spend already made
//     today (no-spend day), already over a weekly limit, or too few days left in the week to reach a
//     perWeek target.
//   - The first period may start part-way (startDate mid-week / mid-month): it counts only if done,
//     otherwise it is off (never missed).
//   - Days before startDate are off; ticks on them are ignored. History is read back at most
//     MAX_DAYS (about 5 years), which bounds the work for a very old start date.
//   - no_spend_day: a day with no kind:'spend' entry. Today is done only once it has ended, so it
//     shows in-progress (or missed as soon as a spend exists).
//   - Auto habits read live, non-projected entries dated up to today (ledger entriesAsOf) whose
//     account is live and not hidden. Amounts are converted with the rates object passed in.
//   - save_monthly is NET saving: transfers into a savings / pot / deposit account from an account that
//     is not one of those, minus transfers out of one of those to an account that is not (moves between
//     savings accounts change nothing). Amounts are what actually arrived in / left the savings account
//     (toAmount for money arriving across currencies), converted to the habit currency only if needed.
//   - no_new_paylater_month: a pay-later account whose creation day falls in the month misses it.
//     Creation day = createdOn (local date at creation), else the local date of createdAt; accounts
//     with neither never count.
import { addDays, isIsoDate } from './format.js';
import { entriesAsOf } from './ledger.js';
import { convert, FALLBACK_RATES } from './fx.js';
import { categoryResolver } from './categories.js';
import { SAVINGS_TYPES } from './models.js';

export const MAX_DAYS = 1830;
export const HEATMAP_WEEKS = 12;
const WEEK_TEMPLATES = new Set(['weekly_spend_under', 'category_limit_per_week']);
const MONTH_TEMPLATES = new Set(['save_monthly', 'no_new_paylater_month']);

/** 0 = Monday ... 6 = Sunday. */
export const dayOfWeek = (iso) => (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;
export const weekStart = (iso) => addDays(iso, -dayOfWeek(iso));
const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
const nextMonth = (iso) => {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
};
const maxIso = (a, b) => (a > b ? a : b);
const minIso = (a, b) => (a < b ? a : b);

export function periodUnit(habit) {
  if (habit?.kind === 'auto') {
    const t = habit.rule?.template;
    return WEEK_TEMPLATES.has(t) ? 'week' : MONTH_TEMPLATES.has(t) ? 'month' : 'day';
  }
  return habit?.schedule?.type === 'perWeek' ? 'week' : 'day';
}

/** Is iso one of a day-unit habit's scheduled days (perWeek / auto habits: every day)? */
export function isScheduledDay(habit, iso) {
  const s = habit?.schedule;
  if (habit?.kind !== 'manual' || s?.type !== 'weekdays') return true;
  return Array.isArray(s.days) && s.days.includes(dayOfWeek(iso));
}

const add = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);
const pad2 = (x) => String(x).padStart(2, '0');

/**
 * The local calendar day an account was created: createdOn (written at creation as that device's
 * local date), else this device's local date of the createdAt timestamp, else '' (never counts).
 */
export function createdDay(a) {
  if (isIsoDate(a?.createdOn)) return a.createdOn;
  const ms = typeof a?.createdAt === 'string' ? Date.parse(a.createdAt) : NaN;
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Single pass over the inputs: value per date (ticks, spend counts, converted totals...) from `from`
 * to today. Returns get(date) -> number.
 */
function indexByDate(habit, { logs, entries, accounts, rates, settings }, from, todayIso) {
  const m = new Map();
  if (habit.kind === 'manual') {
    for (const l of logs ?? []) {
      if (l && !l.deletedAt && l.habitId === habit.id && isIsoDate(l.date) && l.date >= from && l.date <= todayIso) m.set(l.date, 1);
    }
    return m;
  }
  const t = habit.rule?.template;
  const p = habit.rule?.params ?? {};
  const acc = new Map((accounts ?? []).filter((a) => a && !a.deletedAt).map((a) => [a.id, a]));
  if (t === 'no_new_paylater_month') {
    for (const a of acc.values()) {
      const d = createdDay(a);
      if (a.type === 'pay_later' && isIsoDate(d) && d >= from && d <= todayIso) add(m, d, 1);
    }
    return m;
  }
  const visible = (id) => { const a = acc.get(id); return a && !a.hidden ? a : null; };
  const r = rates ?? FALLBACK_RATES;
  const resolve = categoryResolver(settings);
  const wanted = p.categoryId != null ? resolve('spend', p.categoryId)?.id : null;
  const inCategory = (e) => wanted == null || resolve('spend', e.categoryId)?.id === wanted;
  const moneyOf = (amount, from, cur) => { try { return convert(amount, from, cur, r); } catch { return 0; } };
  const money = (e, cur) => moneyOf(e.amount, e.currency, cur);
  const isSav = (a) => !!a && SAVINGS_TYPES.includes(a.type);
  for (const e of entriesAsOf(entries, todayIso)) {
    if (e.date < from) continue;
    if (t === 'save_monthly') {
      if (e.kind !== 'transfer') continue;
      const src = acc.get(e.accountId);
      const dst = acc.get(e.toAccountId);
      if (isSav(src) === isSav(dst)) continue; // savings <-> savings, or spendable <-> spendable: no change
      if (isSav(dst) && visible(dst.id)) { // into savings: what arrived, in the savings account's currency
        const arrived = e.toAmount != null ? [e.toAmount, dst.currency] : [e.amount, e.currency];
        add(m, e.date, moneyOf(...arrived, p.currency));
      } else if (isSav(src) && visible(src.id)) { // taken back out: what left the savings account
        add(m, e.date, -moneyOf(e.amount, e.currency, p.currency));
      }
      continue;
    }
    if (!visible(e.accountId)) continue;
    if (t === 'log_daily') add(m, e.date, 1);
    else if (e.kind === 'spend') {
      if (t === 'no_spend_day') add(m, e.date, 1);
      else if (t === 'weekly_spend_under' && inCategory(e)) add(m, e.date, money(e, p.currency));
      else if (t === 'category_limit_per_week' && inCategory(e)) add(m, e.date, 1);
    }
  }
  return m;
}

/** State of one day for a day-unit habit. */
function dayState(habit, iso, todayIso, start, val) {
  if (iso > todayIso) return 'future';
  if (iso < start || !isScheduledDay(habit, iso)) return 'off';
  const v = val(iso);
  const t = habit.kind === 'auto' ? habit.rule?.template : null;
  if (t === 'no_spend_day') {
    if (v > 0) return 'missed';
    return iso === todayIso ? 'in-progress' : 'done';
  }
  if (v > 0) return 'done';
  return iso === todayIso ? 'in-progress' : 'missed';
}

/** {state, value, target} of one week/month period [pStart, pEnd]. */
function periodState(habit, pStart, pEnd, todayIso, start, val) {
  if (pStart > todayIso) return { state: 'future', value: 0, target: 0 };
  if (pEnd < start) return { state: 'off', value: 0, target: 0 };
  const from = maxIso(pStart, start);
  const to = minIso(pEnd, todayIso);
  let value = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) value += val(d);
  const open = pEnd >= todayIso;
  const partial = from > pStart;
  const p = habit.rule?.params ?? {};
  const t = habit.kind === 'manual' ? 'perWeek' : habit.rule?.template;
  let target;
  let done;
  let failed; // can no longer be done
  if (t === 'perWeek') {
    target = habit.schedule?.times ?? 1;
    done = value >= target;
    const left = Math.round((Date.parse(pEnd) - Date.parse(todayIso)) / 864e5) + 1; // today..end
    failed = !done && open && value + left < target;
  } else if (t === 'weekly_spend_under' || t === 'save_monthly') {
    target = p.amount;
    done = t === 'save_monthly' ? value >= target : value <= target;
    failed = t === 'weekly_spend_under' && !done;
  } else if (t === 'category_limit_per_week') {
    target = p.maxCount;
    done = value <= target;
    failed = !done;
  } else { // no_new_paylater_month
    target = 0;
    done = value === 0;
    failed = !done;
  }
  let state;
  if (open) state = done && t !== 'weekly_spend_under' && t !== 'category_limit_per_week' && t !== 'no_new_paylater_month' ? 'done' : failed ? 'missed' : 'in-progress';
  else state = done ? 'done' : 'missed';
  if (partial && state === 'missed') state = 'off';
  return { state, value, target };
}

/** current streak, best streak from chronological period states (future excluded). */
function streaks(states) {
  let run = 0;
  let best = 0;
  for (const s of states) {
    if (s === 'done') { run++; if (run > best) best = run; } else if (s === 'missed') run = 0;
  }
  return { currentStreak: run, bestStreak: best };
}

const MAP_TODAY = { done: true, missed: false, 'in-progress': 'in-progress', off: 'off', future: 'off' };

/**
 * Stats for one habit. data: {logs, entries, accounts, rates, settings}. Returns
 * {currentStreak, bestStreak, completion30 (0..1), completion30Days (periods judged; 0 = nothing yet),
 *  doneToday: true|false|'in-progress'|'off', tickedToday (manual), current: {state, value, target}
 *  (week/month habits; the open period), last84: [{date, state}] (12 Monday-aligned weeks ending this
 *  Sunday), periodUnit}.
 */
export function habitStats(habit, data, todayIso) {
  const unit = periodUnit(habit);
  const start = isIsoDate(habit?.startDate) ? habit.startDate : todayIso;
  const windowFrom = maxIso(start, addDays(todayIso, -MAX_DAYS));
  const idx = indexByDate(habit, data ?? {}, unit === 'day' ? windowFrom : minIso(weekStart(windowFrom), monthStart(windowFrom)), todayIso);
  const val = (d) => idx.get(d) ?? 0;
  const gridFrom = addDays(weekStart(todayIso), -7 * (HEATMAP_WEEKS - 1));
  const gridTo = addDays(weekStart(todayIso), 6);
  const cutoff = addDays(todayIso, -29);
  const tickedToday = habit?.kind === 'manual' && val(todayIso) > 0;
  let states;
  let todayState;
  let current = null;
  let judged = 0;
  let doneIn30 = 0;
  const last84 = [];
  let periods84 = null; // week/month habits: [{start, end, state}] of the periods the heatmap shows
  if (unit === 'day') {
    const byDay = new Map();
    states = [];
    for (let d = windowFrom; d <= todayIso; d = addDays(d, 1)) {
      const s = dayState(habit, d, todayIso, start, val);
      byDay.set(d, s);
      states.push(s);
      if (d >= cutoff && (s === 'done' || s === 'missed')) { judged++; if (s === 'done') doneIn30++; }
    }
    for (let d = gridFrom; d <= gridTo; d = addDays(d, 1)) last84.push({ date: d, state: byDay.get(d) ?? dayState(habit, d, todayIso, start, val) });
    todayState = byDay.get(todayIso) ?? dayState(habit, todayIso, todayIso, start, val);
  } else {
    const periods = [];
    const step = unit === 'week' ? (d) => addDays(d, 7) : nextMonth;
    const first = unit === 'week' ? weekStart(windowFrom) : monthStart(windowFrom);
    const lastStart = unit === 'week' ? weekStart(gridTo) : monthStart(gridTo);
    const from = minIso(first, unit === 'week' ? gridFrom : monthStart(gridFrom));
    for (let p = from; p <= lastStart; p = step(p)) {
      const end = addDays(step(p), -1);
      periods.push({ start: p, end, ...(p < first ? { state: 'off', value: 0, target: 0 } : periodState(habit, p, end, todayIso, start, val)) });
    }
    states = periods.filter((p) => p.state !== 'future').map((p) => p.state);
    for (const p of periods) {
      if (p.end >= cutoff && p.start <= todayIso && (p.state === 'done' || p.state === 'missed')) { judged++; if (p.state === 'done') doneIn30++; }
    }
    const cur = periods.find((p) => p.start <= todayIso && p.end >= todayIso);
    current = { state: cur.state, value: cur.value, target: cur.target };
    todayState = todayIso < start ? 'off' : cur.state;
    periods84 = periods.filter((p) => p.end >= gridFrom && p.start <= gridTo)
      .map((p) => ({ start: p.start, end: p.end, state: p.start > todayIso ? 'future' : p.end < start ? 'off' : p.state }));
    let pi = 0;
    for (let d = gridFrom; d <= gridTo; d = addDays(d, 1)) {
      while (periods[pi].end < d) pi++;
      const p = periods[pi];
      let s = d > todayIso ? 'future' : d < start ? 'off' : p.state;
      if (habit.kind === 'manual' && s !== 'future' && s !== 'off') {
        // perWeek: a ticked day is done; an unticked day of a done (or still open) week is off.
        if (val(d) > 0) s = 'done';
        else if (s === 'done' || (s === 'in-progress' && d !== todayIso)) s = 'off';
      }
      last84.push({ date: d, state: s });
    }
  }
  return {
    ...streaks(states),
    completion30: judged ? doneIn30 / judged : 0,
    completion30Days: judged,
    doneToday: MAP_TODAY[todayState] ?? 'off',
    tickedToday,
    current,
    last84,
    periodUnit: unit,
    ...(periods84 ? { periods84 } : {}),
  };
}

/** The data habitStats needs, from store state. */
export const habitData = (state) => ({
  logs: state.habitLogs ?? [], entries: state.entries ?? [], accounts: state.accounts ?? [],
  rates: state.settings?.rates ?? FALLBACK_RATES, settings: state.settings ?? {},
});

const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || (a.id < b.id ? -1 : 1);

/** Live, unarchived habits relevant today (scheduled today, started), by name: [{habit, stats}]. */
export function todayHabits(state, todayIso) {
  const data = habitData(state);
  return (state.habits ?? []).filter((h) => h && !h.deletedAt && !h.archived)
    .map((habit) => ({ habit, stats: habitStats(habit, data, todayIso) }))
    .filter((x) => x.stats.doneToday !== 'off')
    .sort((a, b) => byName(a.habit, b.habit));
}

export { byName as compareHabitNames };
