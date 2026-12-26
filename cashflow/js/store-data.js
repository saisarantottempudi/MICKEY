// Whole-store operations for js/store.js: export / import / erase, demo data, and the two questions sync
// asks about everything on the device (hasAnyRecords, queueAll). Same lock and commit as every mutator.
import { transact } from './db.js';
import { demoData, withoutNameClashes } from './seed-demo.js';
import { today } from './format.js';
import { validateBackup } from './backup-validate.js';
import { exportTodos } from './store-todos.js';

const err = (m) => new Error(m);

/** ctx: the store internals plus {db, now, syncable, rebuild, notify, announce, DATA_STORES, NO_SYNC_SETTINGS}. */
export function wholeStoreOps({ db, locked, commit, live, liveGet, all, now, syncable, rebuild, notify, announce, DATA_STORES, NO_SYNC_SETTINGS }) {
  return {
    /** True if this device holds ANY record (tombstones and syncable settings included; device-local settings not). */
    async hasAnyRecords() {
      return [...DATA_STORES, 'settings'].some((st) => [...all[st].values()].some((r) => !(st === 'settings' && NO_SYNC_SETTINGS.has(r.id))));
    },
    /**
     * Queue every syncable record (tombstones included) for push, unchanged. Used only after the user
     * explicitly agreed to copy this device's data into a different sync account. Returns the count.
     */
    queueAll: locked(async () => {
      const changes = [];
      for (const s of [...DATA_STORES, 'settings']) for (const rec of all[s].values()) if (syncable(s, rec)) changes.push({ store: s, rec });
      if (changes.length) await commit(changes);
      return changes.length;
    }),

    exportJson() {
      const strip = (s) => live(s);
      return JSON.stringify({
        version: 1,
        exportedAt: now(),
        accounts: strip('accounts'),
        entries: strip('entries'),
        rules: strip('rules'),
        goals: strip('goals'),
        habits: strip('habits'),
        // Ticks of deleted habits stay on the device (Undo) but are not part of a backup.
        habitLogs: strip('habitLogs').filter((l) => liveGet('habits', l.habitId)),
        ...exportTodos(live),
        settings: strip('settings').filter((r) => !NO_SYNC_SETTINGS.has(r.id)),
      });
    },

    /**
     * DESTRUCTIVE: replaces ALL local records and settings (and the outbox) with the backup's contents. The device-local `rates` setting is kept. The UI must confirm before calling.
     * Imported non-demo records are queued to the outbox so they sync.
     */
    importJson: locked(async (text) => {
      const v = validateBackup(text);
      if (!v.ok) throw Object.assign(err(`InvalidBackup: ${v.errors.join('; ')}`), { code: 'InvalidBackup', errors: v.errors });
      const b = v.backup; // device-local settings (rates) already dropped
      const keys = [...DATA_STORES, 'settings'];
      const rates = all.settings.get('rates');
      const changes = [];
      if (rates) changes.push({ store: 'settings', rec: rates });
      for (const s of keys) for (const rec of b[s]) changes.push({ store: s, rec });
      await commit(changes, { replace: true });
    }),

    /**
     * DESTRUCTIVE: removes every record on this device (settings incl. rates and the outbox too).
     * Nothing is queued: a later sync setup starts from empty. The UI must confirm.
     */
    eraseAll: locked(async () => {
      await commit([], { queue: false, replace: true });
    }),

    /** No-op if any demo record exists. Inserts via the normal write path but skips the outbox. */
    loadDemo: locked(async (todayIso = today()) => {
      if (DATA_STORES.some((s) => [...all[s].values()].some((r) => r.isDemo))) return;
      const data = withoutNameClashes(demoData(todayIso), live('habits'), live('spaces'));
      const t = now();
      const changes = [];
      for (const s of DATA_STORES) for (const r of data[s]) changes.push({ store: s, rec: { ...r, updatedAt: t } });
      await commit(changes, { queue: false });
    }),

    /** Hard-deletes every isDemo record locally (no tombstones, nothing queued). Real data is untouched. */
    clearDemo: locked(async () => {
      const demoIds = new Set([...all.accounts.values()].filter((a) => a.isDemo).map((a) => a.id));
      const hit = (id) => id != null && demoIds.has(id);
      const real = (r) => !r.deletedAt && !r.isDemo;
      const inUse = live('entries').some((e) => real(e) && (hit(e.accountId) || hit(e.toAccountId)))
        || live('rules').some((r) => real(r) && (hit(r.accountId) || hit(r.toAccountId)))
        || live('goals').some((g) => real(g) && (g.accountIds ?? []).some(hit))
        || live('accounts').some((a) => real(a) && (hit(a.parentId) || hit(a.maturesToAccountId)))
        || live('boards').some((b) => real(b) && all.spaces.get(b.spaceId)?.isDemo)
        || live('tasks').some((t) => real(t) && all.boards.get(t.boardId)?.isDemo);
      if (inUse) throw err('DemoInUse');
      const doomed = DATA_STORES.flatMap((s) => [...all[s].values()].filter((r) => r.isDemo).map((r) => [s, r.id]));
      if (!doomed.length) return;
      await transact(db, DATA_STORES, (st) => { for (const [s, id] of doomed) st[s].delete(id); });
      for (const [s, id] of doomed) all[s].delete(id);
      rebuild();
      notify();
      announce();
    }),
  };
}
