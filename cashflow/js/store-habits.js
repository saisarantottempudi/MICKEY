// Habit mutators for js/store.js (kept separate to keep store.js readable). Same patterns as the rest
// of the store: tombstones (deletedAt) instead of deletes, every non-demo write queued for sync, Undo
// via restore*, and multi-record changes in ONE transaction (commit).
// Habit logs: one record per habit per day, id `${habitId}:${date}`. Unticking tombstones it; ticking
// again revives the same record (newer updatedAt), so two devices always talk about the same id.
// A tick on a demo habit is a demo record too (never synced, removed by clearDemo).
import { habitProblems } from './backup-validate.js';
import { isIsoDate, today } from './format.js';

const err = (m) => new Error(m);
const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');

/** ctx: the store internals {locked, create, update, tombstone, restore, commit, liveGet, live, all, stamp}. */
export function habitMutators({ locked, create, update, tombstone, restore, commit, liveGet, live, all, stamp }) {
  // prevName: the stored name of the habit being edited. A clash is only refused when the name
  // changes (case-insensitively): two live habits can share a name after a sync or demo load, and
  // both must stay editable and archivable; renaming into a clash is still refused.
  function checkHabit(rec, prevName = null) {
    if (habitProblems(rec).length) throw err('InvalidHabit');
    const lower = rec.name.toLowerCase();
    if (prevName != null && norm(prevName).toLowerCase() === lower) return;
    if (live('habits').some((h) => h.id !== rec.id && h.name.trim().toLowerCase() === lower)) throw err('DuplicateHabit');
  }
  const clean = (fields) => {
    const rec = { ...fields };
    if ('name' in rec) rec.name = norm(rec.name);
    // A manual habit has a schedule and no rule; an auto habit the other way round.
    if (rec.kind === 'auto') delete rec.schedule;
    if (rec.kind === 'manual') delete rec.rule;
    return rec;
  };

  /** The changes for [{habitId, date, done}] (no write). Throws NotFound / NotManual / InvalidDate (future, before start). */
  function tickChanges(list, todayIso) {
    const seen = new Map();
    for (const { habitId, date, done } of list) {
      const habit = liveGet('habits', habitId);
      if (!habit) throw err('NotFound');
      if (habit.kind !== 'manual') throw err('NotManual');
      if (!isIsoDate(date) || date > todayIso || date < habit.startDate) throw err('InvalidDate');
      seen.set(`${habitId}:${date}`, { habit, date, done: !!done });
    }
    const changes = [];
    for (const [id, { habit, date, done }] of seen) {
      const cur = all.habitLogs.get(id) ?? null;
      const isLive = !!cur && !cur.deletedAt;
      if (done === isLive) continue; // already as asked
      const t = stamp(cur);
      const rec = done
        ? { id, habitId: habit.id, date, updatedAt: t, ...(habit.isDemo ? { isDemo: true } : {}) }
        : { ...cur, deletedAt: t, updatedAt: t };
      changes.push({ store: 'habitLogs', rec, base: cur });
    }
    return changes;
  }

  return {
    /** Create a habit. Throws InvalidHabit (shape, js/backup-validate.js) or DuplicateHabit (name). */
    addHabit: locked((f) => create('habits', clean(f), (rec) => { rec.createdAt = rec.updatedAt; checkHabit(rec); })),
    updateHabit: locked((id, p) => {
      const cur = liveGet('habits', id);
      if (!cur) throw err('NotFound');
      const merged = clean({ ...cur, ...p });
      if (cur.createdAt) merged.createdAt = cur.createdAt; else delete merged.createdAt; // never changes
      const patch = { ...merged };
      // clean() may drop schedule/rule: make the drop explicit in the patch, so update() removes it.
      for (const k of ['schedule', 'rule']) if (!(k in merged)) patch[k] = undefined;
      return update('habits', id, patch, (rec) => {
        for (const k of ['schedule', 'rule']) if (rec[k] === undefined) delete rec[k];
        checkHabit(rec, cur.name);
      });
    }),
    /** Tombstones the habit only: its ticks stay, so Undo (restoreHabit) brings its history back. */
    deleteHabit: locked((id) => tombstone('habits', id)),
    /** Undo deleteHabit. Throws NotFound, or DuplicateHabit if another live habit took its name. */
    restoreHabit: locked((id) => restore('habits', id, checkHabit)),

    /** Tick (done) or untick one day of a manual habit. todayIso: no ticks in the future. */
    setHabitDone: locked(async (habitId, date, done, todayIso = today()) => {
      const changes = tickChanges([{ habitId, date, done }], todayIso);
      if (changes.length) await commit(changes);
    }),
    /** Several ticks/unticks in ONE transaction (all or nothing) and one notification. */
    setHabitTicks: locked(async (list, todayIso = today()) => {
      const changes = tickChanges(list, todayIso);
      if (changes.length) await commit(changes);
    }),
    /** Undo an untick. Throws NotFound (not unticked / unknown / its habit is gone). */
    restoreHabitLog: locked((id) => restore('habitLogs', id, (rec) => { if (!liveGet('habits', rec.habitId)) throw err('NotFound'); })),
  };
}
