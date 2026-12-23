// App state + mutations over IndexedDB. Records are never hard-deleted by normal writes: deletes are
// tombstones (deletedAt) that persist (for sync) but are excluded from `state`.
// Outbox: every non-demo write to accounts/entries/rules/goals/habits/habitLogs/settings (except settings.rates) upserts
// {id: `${store}:${recordId}`, store, recordId, updatedAt}; sync (js/sync.js) drains it via outbox()/ackOutbox().
// Every mutation (local or remote) runs one at a time through a lock, so a remote apply can never
// interleave with a local edit's read-modify-write.
// Several tabs share one IndexedDB but each keeps its own memory copy, so the DB is the authority:
//   - a local edit checks, inside its write transaction, that the stored record is the one it edited;
//     if another tab changed it, memory is reloaded and the edit is redone on the stored version
//   - remote records are compared with the stored record inside the same transaction that writes them
//   - outbox seq numbers are derived from the stored item, so they never repeat across tabs
//   - sync reads pending changes (outbox + records) from the DB, never from this tab's memory
//   - after each write, other tabs are told (opts.channel, a BroadcastChannel) and reload their memory
// updatedAt is monotonic per record: an edit is stamped max(clock, previous updatedAt + 1 ms), so it is
// always newer than the version it replaced, even on a device whose clock is behind (see js/sync.js).
import { getAll, transact } from './db.js';
import { FALLBACK_RATES } from './fx.js';
import { demoData, withoutNameClashes } from './seed-demo.js';
import { today } from './format.js';
import { validateBackup } from './backup-validate.js';
import { DEVICE_LOCAL_SETTINGS } from './models.js';
import { habitMutators } from './store-habits.js';

const DATA_STORES = ['accounts', 'entries', 'rules', 'goals', 'habits', 'habitLogs'];
const NO_SYNC_SETTINGS = new Set(DEVICE_LOCAL_SETTINGS);
const DEFAULT_SETTINGS = () => ({ displayCurrency: 'GBP', buffer: 0, theme: 'system', rates: FALLBACK_RATES });

const isoNow = () => new Date().toISOString();
const err = (m) => new Error(m);

// Key-order-independent JSON, to tell "same record" from "same timestamp, different content".
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
    : JSON.stringify(v));
const validRemote = (r) => r && typeof r === 'object' && typeof r.id === 'string' && r.id !== ''
  && typeof r.updatedAt === 'string' && !Number.isNaN(Date.parse(r.updatedAt));

const STALE = 'Stale';
const ERASED = 'Erased';
const ERASE_GEN = 'eraseGen'; // meta record bumped by every replace-all (erase, import), in the same transaction
const iso = (ms) => new Date(ms).toISOString();

/**
 * opts.now: ISO clock for updatedAt (tests simulate skewed device clocks).
 * opts.channel: a BroadcastChannel-like {postMessage, onmessage} shared with other tabs (optional).
 */
export async function createStore(db, { now = isoNow, channel = null } = {}) {
  // All records including tombstones, keyed by id, per store.
  const all = { ...Object.fromEntries(DATA_STORES.map((s) => [s, new Map()])), settings: new Map() };
  for (const s of Object.keys(all)) for (const r of await getAll(db, s)) all[s].set(r.id, r);

  /** updatedAt for a new version of prev (or a new record): after prev, never before the clock. */
  function stamp(prev) {
    const t = Date.parse(now());
    const p = prev ? Date.parse(prev.updatedAt) : NaN;
    return iso(Number.isFinite(p) && p + 1 > t ? p + 1 : t);
  }

  const state = { accounts: [], entries: [], rules: [], goals: [], habits: [], habitLogs: [], settings: DEFAULT_SETTINGS() };
  const subs = new Set();

  const live = (s) => [...all[s].values()].filter((r) => !r.deletedAt);
  function rebuild() {
    for (const s of DATA_STORES) state[s] = live(s);
    const settings = DEFAULT_SETTINGS();
    for (const r of live('settings')) settings[r.id] = r.value;
    state.settings = settings;
  }
  // A committed write must never fail because of a subscriber: isolate each one.
  const notify = () => {
    for (const fn of [...subs]) {
      try { fn(state); } catch (e) { console.error('subscriber failed', e); }
    }
  };
  rebuild();

  // Monotonic outbox sequence; resumes from the highest stored seq so it never repeats across reloads.
  let seq = (await getAll(db, 'outbox')).reduce((m, o) => Math.max(m, o.seq ?? 0), 0);

  // One mutation at a time (see header). Public mutators are wrapped; internal helpers are not, so a
  // locked function must never call another locked one. A write that found its base record changed by
  // another tab (Stale) is redone after reloading memory from the DB.
  let chain = Promise.resolve();
  const locked = (fn) => (...args) => {
    const p = chain.then(async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await fn(...args);
        } catch (e) {
          if (e?.code !== STALE || attempt >= 4) throw e;
          await reloadRaw();
        }
      }
    });
    chain = p.catch(() => {});
    return p;
  };

  /** Re-read every record from the DB (another tab may have written). Notifies only if anything changed. */
  async function reloadRaw() {
    let changed = false;
    for (const s of Object.keys(all)) {
      const fresh = new Map((await getAll(db, s)).map((r) => [r.id, r]));
      if (fresh.size !== all[s].size || [...fresh].some(([id, r]) => all[s].get(id)?.updatedAt !== r.updatedAt || stable(all[s].get(id)) !== stable(r))) {
        all[s] = fresh;
        changed = true;
      }
    }
    if (changed) { rebuild(); notify(); }
    return changed;
  }
  const announce = () => { try { channel?.postMessage({ type: 'changed' }); } catch { /* closed */ } };
  if (channel) channel.onmessage = () => { store.reload().catch((e) => console.warn('reload failed', e)); };

  const syncable = (storeName, rec) => !rec.isDemo && !(storeName === 'settings' && NO_SYNC_SETTINGS.has(rec.id));

  /**
   * Persist changes [{store, rec, base?}] and their outbox items in ONE transaction, then update memory
   * and notify once. replace:true first clears every store (import). Memory changes only after commit.
   * A change with `base` (the record it was derived from, or null for "none stored") aborts the whole
   * transaction with Stale if the stored record is no longer that version (another tab wrote it).
   */
  async function commit(changes, { queue = true, replace = false } = {}) {
    const items = queue ? changes.filter((c) => syncable(c.store, c.rec)) : [];
    const names = replace ? [...Object.keys(all), 'outbox', 'meta'] : [...new Set([...changes.map((c) => c.store), ...(items.length ? ['outbox'] : [])])];
    let stale = false;
    try {
      await transact(db, names, (st) => {
        if (replace) {
          for (const n of names) if (n !== 'meta') st[n].clear();
          // New erase generation: a sync that started before this (in any tab) can no longer write.
          st.meta.get(ERASE_GEN).onsuccess = (ev) => st.meta.put({ id: ERASE_GEN, value: (ev.target.result?.value ?? 0) + 1 });
        }
        for (const c of changes) {
          if ('base' in c) {
            st[c.store].get(c.rec.id).onsuccess = (ev) => {
              if ((ev.target.result?.updatedAt ?? null) !== (c.base?.updatedAt ?? null)) {
                stale = true;
                ev.target.transaction.abort();
              }
            };
          }
          st[c.store].put(c.rec);
        }
        for (const c of items) {
          const id = `${c.store}:${c.rec.id}`;
          const mine = ++seq;
          // seq only has to change on every write of an item; the stored item may come from another tab.
          st.outbox.get(id).onsuccess = (ev) => {
            const s = Math.max(mine, (ev.target.result?.seq ?? 0) + 1);
            seq = Math.max(seq, s);
            st.outbox.put({ id, store: c.store, recordId: c.rec.id, updatedAt: c.rec.updatedAt, seq: s });
          };
        }
      });
    } catch (e) {
      if (stale) throw Object.assign(err(STALE), { code: STALE });
      throw e;
    }
    if (replace) for (const m of Object.values(all)) m.clear();
    for (const c of changes) all[c.store].set(c.rec.id, c.rec);
    rebuild();
    notify();
    announce();
  }

  const liveGet = (s, id) => {
    const r = all[s].get(id);
    return r && !r.deletedAt ? r : null;
  };
  const requireAccount = (id) => { if (!liveGet('accounts', id)) throw err('UnknownAccount'); };

  function checkRefs(rec) {
    requireAccount(rec.accountId);
    if (rec.kind === 'transfer') {
      if (!rec.toAccountId || rec.toAccountId === rec.accountId) throw err('InvalidTransfer');
      requireAccount(rec.toAccountId);
    }
  }

  async function create(storeName, fields, check) {
    const rec = { ...fields, id: crypto.randomUUID(), updatedAt: stamp(null) };
    check?.(rec);
    await commit([{ store: storeName, rec }]);
    return rec;
  }
  async function update(storeName, id, patch, check) {
    const cur = liveGet(storeName, id);
    if (!cur) throw err('NotFound');
    const rec = { ...cur, ...patch, id, updatedAt: stamp(cur) };
    check?.(rec);
    await commit([{ store: storeName, rec, base: cur }]);
    return rec;
  }
  async function tombstone(storeName, id) {
    const cur = liveGet(storeName, id);
    if (!cur) throw err('NotFound');
    const t = stamp(cur);
    await commit([{ store: storeName, rec: { ...cur, deletedAt: t, updatedAt: t }, base: cur }]);
  }

  /** Undo a tombstone: drop deletedAt, bump updatedAt (so it wins last-writer-wins sync), queue it. */
  async function restore(storeName, id, check) {
    const cur = all[storeName].get(id);
    if (!cur || !cur.deletedAt) throw err('NotFound');
    const { deletedAt, ...rest } = cur;
    const rec = { ...rest, updatedAt: stamp(cur) };
    check?.(rec);
    await commit([{ store: storeName, rec, base: cur }]);
    return rec;
  }

  const refsAccount = (r, id) => r.accountId === id || r.toAccountId === id;

  const beats = (rec, local) => rec.updatedAt > local.updatedAt || (rec.updatedAt === local.updatedAt && stable(rec) !== stable(local));

  /**
   * Apply server records (not queued). Last-writer-wins on updatedAt; on an exact tie the remote copy
   * wins when its content differs, so every device settles on the server's version. Identical records
   * are skipped. The comparison is made against the STORED record inside the write transaction (another
   * tab may have written since this tab's memory was loaded). A pending outbox item that the winning
   * remote record supersedes (same or older updatedAt) is dropped in the same transaction, so a pulled
   * record is never pushed back. Records are stored as received: an entry whose account hasn't arrived
   * yet is kept, never dropped. Device-local settings and malformed records are ignored.
   */
  async function applyRemoteRaw(storeName, records, opts) {
    if (!all[storeName]) throw err('InvalidRecord');
    const cands = new Map();
    for (const rec of records) {
      if (!validRemote(rec)) continue;
      if (storeName === 'settings' && NO_SYNC_SETTINGS.has(rec.id)) continue;
      const prev = cands.get(rec.id);
      if (!prev || beats(rec, prev)) cands.set(rec.id, rec);
    }
    if (!cands.size) return 0;
    return writeIfCurrent(storeName, [...cands.values()].map((rec) => ({ rec, ok: (stored) => !stored || beats(rec, stored), dropIf: (o) => !(o.updatedAt > rec.updatedAt) })), opts);
  }

  /**
   * One transaction over storeName + outbox: for each {rec, ok, dropIf}, read the stored record, write
   * rec only if ok(stored), and then delete its outbox item if dropIf(item). Memory takes the DB's view
   * of every record touched. Returns the number written.
   */
  async function writeIfCurrent(storeName, list, { eraseGen } = {}) {
    const seen = new Map();
    const written = new Map();
    let erased = false;
    try {
      await transact(db, [storeName, 'outbox', 'meta'], (st) => {
        // Checked first, in the same transaction as the writes: if the device was erased since the
        // caller read eraseGen (in this or another tab), nothing below is written.
        if (eraseGen !== undefined) {
          st.meta.get(ERASE_GEN).onsuccess = (ev) => {
            if ((ev.target.result?.value ?? 0) !== eraseGen) { erased = true; ev.target.transaction.abort(); }
          };
        }
        writeAll(st);
      });
    } catch (e) {
      if (erased) throw Object.assign(err(ERASED), { code: ERASED });
      throw e;
    }
    function writeAll(st) {
      for (const { rec, ok, dropIf } of list) {
        st[storeName].get(rec.id).onsuccess = (ev) => {
          const stored = ev.target.result;
          if (stored) seen.set(rec.id, stored);
          if (!ok(stored)) return;
          st[storeName].put(rec);
          written.set(rec.id, rec);
          if (!dropIf) return;
          const oid = `${storeName}:${rec.id}`;
          st.outbox.get(oid).onsuccess = (e2) => { if (e2.target.result && dropIf(e2.target.result)) st.outbox.delete(oid); };
        };
      }
    }
    let changed = false;
    for (const [id, r] of [...seen, ...written]) {
      if (all[storeName].get(id) !== r && stable(all[storeName].get(id)) !== stable(r)) changed = true;
      all[storeName].set(id, r);
    }
    if (changed) { rebuild(); notify(); }
    if (written.size) announce();
    return written.size;
  }

  const store = {
    state,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },

    // createdAt: when the account was first saved (the no-new-pay-later habit reads it).
    addAccount: locked((f) => create('accounts', { ...f, createdAt: f.createdAt ?? now(), createdOn: f.createdOn ?? today() })),
    updateAccount: locked((id, p) => update('accounts', id, p)),
    deleteAccount: locked(async (id) => {
      if (live('entries').some((e) => refsAccount(e, id))) throw err('AccountHasEntries');
      if (live('rules').some((r) => refsAccount(r, id))) throw err('AccountHasRules');
      // Same checks as the UI (accountDependents): never leave a pot, goal or maturing deposit dangling.
      if (live('accounts').some((a) => a.parentId === id)) throw err('AccountHasPots');
      if (live('goals').some((g) => (g.accountIds ?? []).includes(id))) throw err('AccountHasGoals');
      if (live('accounts').some((a) => a.maturesToAccountId === id)) throw err('AccountHasDeposits');
      await tombstone('accounts', id);
    }),
    restoreAccount: locked((id) => restore('accounts', id)),

    addEntry: locked((f) => create('entries', f, checkRefs)),
    updateEntry: locked((id, p) => update('entries', id, p, checkRefs)),
    deleteEntry: locked((id) => tombstone('entries', id)),
    /** Undo deleteEntry. Throws NotFound (not deleted / unknown) or UnknownAccount (its account is gone). */
    restoreEntry: locked((id) => restore('entries', id, checkRefs)),

    /**
     * Several entries in ONE transaction and one notification (a split bill's spend + transfer): all are
     * written or none. Each is checked like addEntry first. Resolves with the stored records, in order.
     */
    addEntries: locked(async (list) => {
      const recs = list.map((f) => ({ ...f, id: crypto.randomUUID(), updatedAt: stamp(null) }));
      recs.forEach(checkRefs);
      await commit(recs.map((rec) => ({ store: 'entries', rec })));
      return recs;
    }),
    /** Tombstone several live entries atomically (e.g. both halves of a split). Throws NotFound. */
    deleteEntries: locked(async (ids) => {
      const changes = ids.map((id) => {
        const cur = liveGet('entries', id);
        if (!cur) throw err('NotFound');
        const t = stamp(cur);
        return { store: 'entries', rec: { ...cur, deletedAt: t, updatedAt: t }, base: cur };
      });
      await commit(changes);
    }),
    /** Undo deleteEntries atomically. Throws NotFound or UnknownAccount (an account is gone). */
    restoreEntries: locked(async (ids) => {
      const changes = ids.map((id) => {
        const cur = all.entries.get(id);
        if (!cur || !cur.deletedAt) throw err('NotFound');
        const { deletedAt, ...rest } = cur;
        const rec = { ...rest, updatedAt: stamp(cur) };
        checkRefs(rec);
        return { store: 'entries', rec, base: cur };
      });
      await commit(changes);
    }),

    addRule: locked((f) => create('rules', f, checkRefs)),
    updateRule: locked((id, p) => update('rules', id, p, checkRefs)),
    deleteRule: locked((id) => tombstone('rules', id)),
    /** Undo deleteRule. Throws NotFound or UnknownAccount (its account is gone). */
    restoreRule: locked((id) => restore('rules', id, checkRefs)),

    /** Create (no id / unknown id) or update (known live id) a goal. */
    saveGoal: locked((g) => (g.id && liveGet('goals', g.id) ? update('goals', g.id, g) : create('goals', g))),
    deleteGoal: locked((id) => tombstone('goals', id)),
    restoreGoal: locked((id) => restore('goals', id)),

    ...habitMutators({ locked, create, update, tombstone, restore, commit, liveGet, live, all, stamp }),

    setSetting: locked(async (key, value) => {
      const base = all.settings.get(key) ?? null;
      await commit([{ store: 'settings', rec: { id: key, value, updatedAt: stamp(base) }, base }]);
    }),
    /** Several settings in one transaction and one notification, e.g. {buffer, bufferCurrency}. */
    setSettings: locked(async (values) => {
      await commit(Object.entries(values).map(([id, value]) => {
        const base = all.settings.get(id) ?? null;
        return { store: 'settings', rec: { id, value, updatedAt: stamp(base) }, base };
      }));
    }),

    outbox: () => getAll(db, 'outbox'),
    /**
     * What sync must push: every outbox item with its record as STORED NOW (read from the DB in one
     * transaction, so a record written by another tab is never missed). rec is null only if the record
     * is truly gone from the DB.
     */
    pending() {
      return new Promise((resolve, reject) => {
        const names = ['outbox', ...Object.keys(all)];
        const tx = db.transaction(names, 'readonly');
        const out = [];
        tx.objectStore('outbox').getAll().onsuccess = (ev) => {
          for (const item of ev.target.result) {
            const entry = { item, rec: null };
            out.push(entry);
            if (all[item.store]) tx.objectStore(item.store).get(item.recordId).onsuccess = (e2) => { entry.rec = e2.target.result ?? null; };
          }
        };
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    },
    /**
     * After a push: the server's copy of records we sent, [{rec, sentUpdatedAt}]. Each is stored (not
     * queued) only if the stored record is still exactly the version that was sent; a newer local edit
     * is left alone (its own outbox item pushes it). Returns the number written.
     */
    applyServerCopies: locked((storeName, list, opts) => {
      if (!all[storeName]) throw err('InvalidRecord');
      if (!list.length) return 0;
      return writeIfCurrent(storeName, list.map(({ rec, sentUpdatedAt }) => ({ rec, ok: (stored) => !!stored && stored.updatedAt === sentUpdatedAt })), opts);
    }),
    /**
     * The device's erase generation as stored NOW (not cached: another tab may have erased). Pass it as
     * {eraseGen} to applyRemoteMany / applyServerCopies, which then refuse (code 'Erased') to write
     * anything if an erase happened in between.
     */
    eraseGeneration() {
      return new Promise((resolve, reject) => {
        const tx = db.transaction('meta', 'readonly');
        let v = 0;
        tx.objectStore('meta').get(ERASE_GEN).onsuccess = (ev) => { v = ev.target.result?.value ?? 0; };
        tx.oncomplete = () => resolve(v);
        tx.onerror = () => reject(tx.error);
      });
    },
    /** Re-read memory from the DB (another tab wrote). Resolves true if anything changed. */
    reload: locked(() => reloadRaw()),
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
    /** Ack pushed items [{id, seq}]. An item is deleted only if its stored seq is unchanged (no newer write). */
    ackOutbox: locked(async (items) => {
      await transact(db, ['outbox'], ({ outbox }) => {
        for (const { id, seq: s } of items) {
          outbox.get(id).onsuccess = (ev) => { if (ev.target.result?.seq === s) outbox.delete(id); };
        }
      });
    }),

    /** Apply one record received from the server (see applyRemoteRaw). Returns true if it was applied. */
    applyRemote: locked(async (storeName, record) => {
      if (!all[storeName] || !record || typeof record.id !== 'string') throw err('InvalidRecord');
      return (await applyRemoteRaw(storeName, [record])) === 1;
    }),
    /**
     * Apply many server records of one store in one transaction and one notification; returns the count
     * applied. opts.eraseGen: see eraseGeneration().
     */
    applyRemoteMany: locked((storeName, records, opts) => applyRemoteRaw(storeName, records, opts)),

    /** A copy of the stored record, tombstones included (sync pushes deletes), or null. */
    getRecord(storeName, id) {
      const r = all[storeName]?.get(id);
      return r ? structuredClone(r) : null;
    },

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
        settings: strip('settings').filter((r) => !NO_SYNC_SETTINGS.has(r.id)),
      });
    },

    /**
     * DESTRUCTIVE: replaces ALL local accounts/entries/rules/goals/habits/ticks/settings (and the outbox) with the
     * backup's contents. The device-local `rates` setting is kept. The UI must confirm before calling.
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
     * DESTRUCTIVE: removes every record on this device (accounts, entries, rules, goals, settings incl.
     * rates, the outbox). Nothing is queued: a later sync setup starts from empty. The UI must confirm.
     */
    eraseAll: locked(async () => {
      await commit([], { queue: false, replace: true });
    }),

    /** No-op if any demo record exists. Inserts via the normal write path but skips the outbox. */
    loadDemo: locked(async (todayIso = today()) => {
      if (DATA_STORES.some((s) => [...all[s].values()].some((r) => r.isDemo))) return;
      const data = withoutNameClashes(demoData(todayIso), live('habits'));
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
        || live('accounts').some((a) => real(a) && (hit(a.parentId) || hit(a.maturesToAccountId)));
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
  return store;
}
