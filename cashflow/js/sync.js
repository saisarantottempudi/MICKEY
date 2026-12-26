// Sync between this device's store and the owner's Supabase project (via js/supabase-lite.js or any
// client with the same interface: signIn, signOut, session, select, upsert, count).
//
// Model: local-first. The store is the source of truth for the UI; sync moves records both ways.
//   - Last write wins per record by updatedAt. On an exact tie the server's copy wins (store
//     applyRemoteMany), and the server keeps the newer of two writes (trigger in supabase/schema.sql),
//     so every device converges on the same version.
//   - Push drains the store outbox in batches of BATCH_SIZE rows and acks a batch only after the server
//     accepted it. A failed push leaves the outbox as it was; the next trigger retries.
//   - Pull is incremental: a per-user cursor (server synced_at, minus OVERLAP_MS) is kept in
//     localStorage, never in the synced data. Tables are pulled parents first. A record that
//     references something not (yet) on this device is kept as received, never dropped: money
//     records are never silently lost, and the screens already tolerate a missing account.
//     To-dos without a live board or space are hidden by the views, so info().orphans counts them.
//   - Clock skew: every local edit is stamped max(clock, edited version + 1 ms) (js/store.js), so it
//     is always newer than the version it replaces. The server caps updated_at at its own now + 5 min
//     (FUTURE_CAP_MS) and compares against the stored value capped the same way. The client keeps the
//     server's value as received (no second, client-clock cap), so its view of a record is never older
//     than the server's copy and an edit made on top of it can't be refused as "older".
//   - Every push asks for the rows the server actually wrote (return=representation). A row the server
//     refused (a newer version is stored) is looked up: the server's copy won and is applied here, and
//     only then is the outbox item acked. A refused row whose server copy is missing or older is kept
//     queued and reported as a server problem. A written row whose updated_at the server capped is
//     re-stamped here with the server's value, so this device and the server agree.
//   - Rows from the cloud are validated like a backup file (js/backup-validate.js syncRecordProblems)
//     and rows more than FAR_FUTURE_MS ahead of this device's clock are refused: invalid rows are never
//     applied, are counted per user in the cursor, and shown as a notice in the status.
//   - Several tabs: one sync at a time across tabs (navigator.locks 'cashflow-sync' when available),
//     and pending changes are read from IndexedDB, not this tab's memory (js/store.js pending()).
//   - Records applied from the server never re-enter the outbox (no echo).
// Triggers: push ~1.5 s after each local write; sync on `online`, when the app becomes visible, and
// every 60 s while visible. Only one push/pull runs at a time. Nothing runs, and no timer exists,
// while signed out or before the first sign-in on this device has been confirmed.
import { DEVICE_LOCAL_SETTINGS } from './models.js';
import { SESSION_KEY, SyncError } from './supabase-lite.js';
import { syncRecordProblems } from './backup-validate.js';
import { countOrphans } from './todos.js';

export const SYNC_TABLES = Object.freeze(['accounts', 'goals', 'rules', 'entries', 'settings', 'habits', 'habit_logs', 'spaces', 'boards', 'tasks']); // pull + push order
// Server table <-> store name, where they differ (Postgres tables are snake_case).
const STORE_OF = Object.freeze({ habit_logs: 'habitLogs' });
const TABLE_OF = Object.freeze({ habitLogs: 'habit_logs' });
export const storeOf = (table) => STORE_OF[table] ?? table;
export const tableOf = (storeName) => TABLE_OF[storeName] ?? storeName;
export const BATCH_SIZE = 200;
export const OVERLAP_MS = 5000;
export const FUTURE_CAP_MS = 5 * 60 * 1000; // the server's cap (schema.sql); the client doesn't re-cap
export const FAR_FUTURE_MS = 24 * 60 * 60 * 1000; // a pulled row this far ahead of our clock is refused
export const LOCK_NAME = 'cashflow-sync';
export const PUSH_DEBOUNCE_MS = 1500;
export const PULL_EVERY_MS = 60 * 1000;
export const SYNC_KEY_PREFIX = 'cashflow.sync.';
export const CURSOR_PREFIX = `${SYNC_KEY_PREFIX}cursor.`;
/** Which sync identity ({origin, userId}) the data on this device belongs to. Cleared only by erase. */
export const OWNER_KEY = `${SYNC_KEY_PREFIX}owner`;
/** Pull cursor key: one per backend origin and user, so a session or cursor never crosses backends. */
export const cursorKey = (origin, uid) => `${CURSOR_PREFIX}${encodeURIComponent(origin ?? '')}|${uid}`;
const COUNTED = ['accounts', 'entries', 'rules', 'goals', 'habits', 'spaces', 'boards', 'tasks'];
const LOCAL_ONLY = new Set(DEVICE_LOCAL_SETTINGS);

const MESSAGES = {
  network: 'Can’t reach the sync server. Your changes are saved here and will sync when it’s reachable.',
  session: 'Your sign-in has expired. Sign in again to keep syncing.',
  server: 'The sync server had a problem. MICKEY will try again shortly.',
  schema: 'Your Supabase project is missing tables this version needs. Run supabase/schema.sql again (new tables) in its SQL Editor.',
  auth: 'Email or password is wrong.',
  stale: 'You signed in or out of sync in another MICKEY tab. Try again here if you still want to.',
};
/** User-facing text for a sync failure. Chosen by error code only, so no server text or secret leaks. */
export const friendlyError = (e) => MESSAGES[e?.code] ?? 'Sync didn’t finish. MICKEY will try again shortly.';
/** Notice for rows from the cloud that were refused as invalid. */
export const ignoredMessage = (n) => (n === 1
  ? '1 record from the cloud was ignored because it looked invalid.'
  : `${n} records from the cloud were ignored because they looked invalid.`);
const serverProblem = () => Object.assign(new Error('server copy not confirmed'), { code: 'server' });

const iso = (ms) => new Date(ms).toISOString();

/** Store record -> table row (user_id is added by the client). */
export const toRow = (rec) => ({ id: rec.id, data: rec, updated_at: rec.updatedAt, deleted_at: rec.deletedAt ?? null });

/**
 * Table row -> store record, timestamps normalised to millisecond ISO (the server's value, not capped
 * again: see the header); null if the row is malformed.
 */
export function fromRow(row) {
  if (!row || typeof row.id !== 'string' || !row.id || !row.data || typeof row.data !== 'object' || Array.isArray(row.data)) return null;
  const t = Date.parse(row.updated_at);
  if (!Number.isFinite(t) || Math.abs(t) > 8.64e15 || new Date(t).getUTCFullYear() > 9999) return null;
  const { deletedAt: _ignored, ...data } = row.data;
  const rec = { ...data, id: row.id, updatedAt: iso(t) };
  if (row.deleted_at) {
    const d = Date.parse(row.deleted_at);
    if (!Number.isFinite(d)) return null; // a delete with an unreadable time must not come back as live
    rec.deletedAt = iso(d);
  }
  return rec;
}

const ABORT = Symbol('sync aborted');

export function createSync(client, store, opts = {}) {
  const storage = opts.storage ?? globalThis.localStorage;
  const nowMs = opts.now ?? Date.now;
  const isOnline = opts.isOnline ?? (() => globalThis.navigator?.onLine !== false);
  const win = opts.win ?? globalThis.window;
  const doc = opts.doc ?? globalThis.document;
  const timers = {
    setTimeout: opts.setTimeout ?? ((f, ms) => globalThis.setTimeout(f, ms)),
    clearTimeout: opts.clearTimeout ?? ((i) => globalThis.clearTimeout(i)),
    setInterval: opts.setInterval ?? ((f, ms) => globalThis.setInterval(f, ms)),
    clearInterval: opts.clearInterval ?? ((i) => globalThis.clearInterval(i)),
  };
  const debounceMs = opts.debounceMs ?? PUSH_DEBOUNCE_MS;
  const locks = opts.locks === undefined ? globalThis.navigator?.locks ?? null : opts.locks;
  const pullEveryMs = opts.pullEveryMs ?? PULL_EVERY_MS;

  let gen = 0; // bumped by sign-out / session end: an in-flight job that sees a new gen stops
  let confirmed = false; // signed in AND this device's first merge settled
  let pendingMerge = false;
  let pendingForeign = false; // the pending question is about another account's data on this device
  // The user (and owner marker, as stored) the pending question was asked for. Another tab may change
  // the shared session meanwhile: then answering it must do nothing to the shared state.
  let pendingUid = null;
  let pendingOwnerRaw = null;
  // The user of a question that was dropped (another tab switched the session): a later sign-out from
  // this tab must only ever end THAT user's session, never fall back to whoever is stored now.
  let droppedUid = null;
  const stillPending = () => pendingMerge && !!pendingUid && session()?.userId === pendingUid
    && storage.getItem(OWNER_KEY) === pendingOwnerRaw;
  /** Forget this tab's question only; the shared session and cursors belong to whoever set them. */
  function dropPending() {
    if (pendingUid) droppedUid = pendingUid;
    pendingMerge = false;
    pendingForeign = false;
    pendingUid = null;
    pendingOwnerRaw = null;
    notify();
  }
  const staleError = () => new SyncError('stale', 'The signed-in user changed in another tab.');
  /**
   * Throws stale (after dropping the question) unless it still belongs to the stored session and the
   * owner marker is still the one the foreign decision was based on.
   */
  function assertPending() {
    if (stillPending()) return;
    dropPending();
    throw staleError();
  }
  const origin = client.origin ?? '';
  let phase = 'idle'; // idle | syncing | synced | error
  let error = null;
  let lastAt = null;
  const subs = new Set();

  // ---------------------------------------------------------------- device-local cursor (per user)
  const keyFor = (uid) => cursorKey(origin, uid);
  function readCursor(uid) {
    try {
      const c = JSON.parse(storage.getItem(keyFor(uid)));
      return c && typeof c === 'object' && c.tables && typeof c.tables === 'object' ? c : null;
    } catch { return null; }
  }
  const writeCursor = (uid, c) => { try { storage.setItem(keyFor(uid), JSON.stringify(c)); } catch { /* storage blocked */ } };
  const clearCursor = (uid) => { try { storage.removeItem(keyFor(uid)); } catch { /* ignore */ } };
  function readOwner() {
    try {
      const o = JSON.parse(storage.getItem(OWNER_KEY));
      return o && typeof o.userId === 'string' ? o : null;
    } catch { return null; }
  }
  const writeOwner = (uid) => { try { storage.setItem(OWNER_KEY, JSON.stringify({ origin, userId: uid })); } catch { /* storage blocked */ } };

  // ---------------------------------------------------------------- status
  const session = () => { try { return client.session(); } catch { return null; } };
  // The identity this tab confirmed (settle). Tabs share the stored session and owner marker, so another
  // tab signing in as someone else (or erasing) changes them under us: from then on this tab must not
  // sync at all (stillMine false), and must not clear the other tab's session either.
  let me = null; // {uid, origin}
  function stillMine() {
    if (!me || session()?.userId !== me.uid) return false;
    const o = readOwner();
    return !!o && o.userId === me.uid && (o.origin ?? '') === me.origin;
  }
  const signedIn = () => confirmed && stillMine();
  /** This tab's identity is no longer the stored one: stop quietly, touching nothing shared. */
  function abandon() {
    if (!confirmed) return;
    gen++;
    stop();
    confirmed = false;
    phase = 'idle';
    error = null;
    notify();
  }
  function status() {
    if (!signedIn() || !isOnline()) return 'offline';
    if (phase === 'syncing' || phase === 'error') return phase;
    return lastAt ? 'synced' : 'syncing';
  }
  function ignoredCount() {
    const uid = signedIn() ? session()?.userId : null;
    const c = uid && readCursor(uid);
    return c?.ignored && typeof c.ignored === 'object' ? Object.keys(c.ignored).length : 0;
  }
  function info() {
    const ignored = ignoredCount();
    return {
      status: status(), signedIn: signedIn(), pendingMerge, pendingForeign, online: isOnline(),
      email: signedIn() || pendingMerge ? session()?.email ?? null : null, lastSyncedAt: lastAt,
      lastError: error ?? (ignored ? ignoredMessage(ignored) : null), ignored,
      orphans: countOrphans(store.state),
    };
  }
  function notify() {
    const i = info();
    for (const fn of [...subs]) { try { fn(i); } catch (e) { console.error('sync subscriber failed', e); } }
  }

  // ---------------------------------------------------------------- single-flight job queue
  let active = null;
  let next = null;
  function schedule(kind) {
    if (next) { if (next.kind !== kind) next.kind = 'sync'; return next.promise; }
    if (!active) return begin(kind);
    const n = { kind };
    next = n;
    n.promise = active.then(() => { next = null; return begin(n.kind); });
    return n.promise;
  }
  function begin(kind) {
    const p = run(kind).finally(() => { if (active === p) active = null; });
    active = p;
    return p;
  }
  // After every await: still the same job, and still the identity this tab confirmed.
  const check = (g) => {
    if (g !== gen) throw ABORT;
    if (!stillMine()) { abandon(); throw ABORT; }
  };

  // One sync at a time across this device's tabs when the browser supports Web Locks.
  async function run(kind) {
    const g = gen;
    if (confirmed && !stillMine()) abandon();
    if (!signedIn() || !isOnline()) { notify(); return; }
    if (!locks) return runLocked(kind, g);
    try {
      await locks.request(LOCK_NAME, () => runLocked(kind, g));
    } catch (e) {
      // Only the lock itself can throw here (runLocked catches everything): report it, retry later.
      if (g !== gen) return;
      console.warn('sync: lock unavailable', e?.name);
      error = friendlyError(e);
      phase = 'error';
      notify();
    }
  }

  /** Run fn with this device's sync lock held (no sync running in any tab), after this tab's own job. */
  async function exclusive(fn) {
    const job = async () => { try { await active; } catch { /* settled */ } return fn(); };
    return locks ? locks.request(LOCK_NAME, job) : job();
  }

  async function runLocked(kind, g) {
    if (confirmed && !stillMine()) abandon();
    if (g !== gen || !signedIn() || !isOnline()) { notify(); return; }
    phase = 'syncing';
    notify();
    try {
      const eraseGen = await store.eraseGeneration();
      check(g);
      // A project whose schema.sql is from before an update lacks the newest tables. The others still sync
      // both ways; then the status says what to run.
      let missing = null;
      const each = async (fn) => { try { await fn(); } catch (e) { if (e?.code !== 'schema') throw e; missing ??= e; } };
      if (kind !== 'push') await doPull(g, eraseGen, each);
      if (kind !== 'pull') await doPush(g, eraseGen, each);
      if (missing) throw missing;
      check(g);
      phase = 'synced';
      error = null;
      lastAt = iso(nowMs());
      const c = readCursor(me.uid);
      if (c) writeCursor(me.uid, { ...c, at: lastAt });
    } catch (e) {
      if (e === ABORT || g !== gen) return;
      // 'stale': the stored session changed user under a request; 'Erased': the device was erased
      // (another tab). Either way this tab's identity/data is gone: stop without touching shared state.
      if (e?.code === 'stale' || e?.code === 'Erased') { abandon(); return; }
      error = friendlyError(e);
      if (e?.code === 'session') await endSession();
      else phase = 'error';
    } finally {
      notify();
    }
  }

  /** each(fn): runs the work for one table; a table the project doesn't have is noted, not fatal. */
  async function doPull(g, eraseGen, each) {
    const uid = me.uid;
    const cur = readCursor(uid) ?? { tables: {} };
    const ignored = cur.ignored && typeof cur.ignored === 'object' ? cur.ignored : {};
    for (const t of SYNC_TABLES) await each(async () => {
      const c = cur.tables[t];
      const since = c ? iso(Date.parse(c) - OVERLAP_MS) : undefined;
      const rows = await client.select(t, { since, uid });
      check(g);
      const now = nowMs();
      let max = c ? Date.parse(c) : 0;
      const recs = [];
      for (const row of rows) {
        const s = Date.parse(row?.synced_at ?? row?.updated_at);
        if (Number.isFinite(s) && s > max) max = s;
        const rec = fromRow(row);
        if (rec && t === 'settings' && LOCAL_ONLY.has(rec.id)) continue;
        const key = `${t}:${typeof row?.id === 'string' ? row.id.slice(0, 200) : '?'}`;
        if (!rec || Date.parse(rec.updatedAt) > now + FAR_FUTURE_MS || syncRecordProblems(storeOf(t), rec).length) {
          ignored[key] = typeof row?.updated_at === 'string' ? row.updated_at.slice(0, 40) : '?';
          continue;
        }
        delete ignored[key];
        recs.push(rec);
      }
      check(g); // before applying: same user, same owner, not erased (eraseGen is checked in the write)
      if (recs.length) await store.applyRemoteMany(storeOf(t), recs, { eraseGen });
      check(g); // and before writing the cursor
      if (max) cur.tables[t] = iso(max);
      cur.ignored = ignored;
      writeCursor(uid, cur);
    });
  }

  /**
   * Server copy of a row -> validated store record, or null. Same rules as pull: invalid or far-future
   * rows are never applied (adopted) here; they are counted as ignored.
   */
  const serverRec = (t, row) => {
    const rec = fromRow(row);
    return rec && Date.parse(rec.updatedAt) <= nowMs() + FAR_FUTURE_MS && !syncRecordProblems(storeOf(t), rec).length ? rec : null;
  };
  function markIgnored(uid, rows) {
    if (!rows.length) return;
    const cur = readCursor(uid) ?? { tables: {} };
    const ignored = cur.ignored && typeof cur.ignored === 'object' ? cur.ignored : {};
    for (const [t, row] of rows) ignored[`${t}:${String(row.id).slice(0, 200)}`] = typeof row.updated_at === 'string' ? row.updated_at.slice(0, 40) : '?';
    writeCursor(uid, { ...cur, ignored });
  }

  async function doPush(g, eraseGen, each) {
    const uid = me.uid;
    const ignoredRows = [];
    const pending = (await store.pending()).sort((a, b) => a.item.seq - b.item.seq);
    check(g);
    const byTable = new Map();
    const stale = [];
    for (const { item, rec } of pending) {
      // rec is read from IndexedDB: null means the record is really gone (erased), not just unknown here.
      const t = tableOf(item.store);
      if (!rec || rec.isDemo || !SYNC_TABLES.includes(t) || (item.store === 'settings' && LOCAL_ONLY.has(rec.id))) { stale.push(item); continue; }
      if (!byTable.has(t)) byTable.set(t, []);
      byTable.get(t).push({ it: item, row: toRow(rec) });
    }
    const ack = (list) => store.ackOutbox(list.map(({ id, seq }) => ({ id, seq })));
    if (stale.length) await ack(stale);
    let unconfirmed = 0;
    for (const t of SYNC_TABLES) await each(async () => {
      const list = byTable.get(t) ?? [];
      for (let i = 0; i < list.length; i += BATCH_SIZE) {
        const chunk = list.slice(i, i + BATCH_SIZE);
        const written = await client.upsert(t, chunk.map((x) => x.row), { uid });
        check(g);
        if (!Array.isArray(written)) throw serverProblem();
        const wrote = new Map(written.filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
        const refused = chunk.filter((x) => !wrote.has(x.row.id));
        const kept = new Map();
        if (refused.length) {
          for (const r of await client.selectIds(t, refused.map((x) => x.row.id), { uid })) if (r && typeof r.id === 'string') kept.set(r.id, r);
          check(g);
        }
        const acks = [];
        const copies = [];
        for (const x of chunk) {
          const sent = x.row.updated_at;
          const w = wrote.get(x.row.id);
          if (w) {
            // Written. If the server capped the timestamp, take its value so both sides agree.
            acks.push(x.it);
            const rec = serverRec(t, w);
            if (rec && rec.updatedAt !== sent) copies.push({ rec, sentUpdatedAt: sent });
            continue;
          }
          const k = kept.get(x.row.id);
          const kMs = k ? Date.parse(k.updated_at) : NaN;
          if (!Number.isFinite(kMs) || kMs < Date.parse(sent)) { unconfirmed++; continue; } // never ack an unapplied write
          // Refused because the server holds a newer version: it won last-write-wins. Show it here.
          acks.push(x.it);
          const rec = serverRec(t, k);
          if (rec) copies.push({ rec, sentUpdatedAt: sent });
          else ignoredRows.push([t, k]); // kept here as it is; the bad server row is reported, not adopted
        }
        if (copies.length) await store.applyServerCopies(storeOf(t), copies, { eraseGen });
        check(g);
        if (acks.length) await ack(acks);
      }
    });
    check(g);
    markIgnored(uid, ignoredRows);
    if (unconfirmed) throw serverProblem();
  }

  // ---------------------------------------------------------------- triggers
  let started = false;
  let pushTimer = null;
  let pollTimer = null;
  let unsubStore = null;
  const visible = () => !doc || doc.visibilityState !== 'hidden';
  function schedulePush() {
    if (!signedIn() || !isOnline()) return;
    if (pushTimer) timers.clearTimeout(pushTimer);
    pushTimer = timers.setTimeout(() => { pushTimer = null; schedule('push'); }, debounceMs);
  }
  const startPoll = () => { pollTimer ??= timers.setInterval(() => schedule('sync'), pullEveryMs); };
  const stopPoll = () => { if (pollTimer) timers.clearInterval(pollTimer); pollTimer = null; };
  const onOnline = () => { notify(); schedule('sync'); };
  const onOffline = () => notify();
  // Another tab changed the stored session or owner (sign-in as someone else, sign-out, erase).
  const onStorage = (e) => {
    if (e?.key != null && e.key !== SESSION_KEY && e.key !== OWNER_KEY) return;
    if (confirmed && !stillMine()) abandon();
    if (pendingMerge && !stillPending()) dropPending();
  };
  // Always listening (not only while syncing): a pending question must also notice another tab.
  win?.addEventListener('storage', onStorage);
  const onVisibility = () => {
    if (visible()) { startPoll(); schedule('sync'); } else stopPoll();
  };

  function start() {
    if (started || !signedIn()) return;
    started = true;
    unsubStore = store.subscribe(() => schedulePush());
    win?.addEventListener('online', onOnline);
    win?.addEventListener('offline', onOffline);
    doc?.addEventListener('visibilitychange', onVisibility);
    if (visible()) startPoll();
  }
  function stop() {
    started = false;
    unsubStore?.();
    unsubStore = null;
    win?.removeEventListener('online', onOnline);
    win?.removeEventListener('offline', onOffline);
    doc?.removeEventListener('visibilitychange', onVisibility);
    if (pushTimer) timers.clearTimeout(pushTimer);
    pushTimer = null;
    stopPoll();
  }

  // ---------------------------------------------------------------- session
  /** The server no longer accepts our session: stop locally, keep the cursor so signing in resumes. */
  async function endSession() {
    const uid = me?.uid;
    gen++;
    stop();
    confirmed = false;
    phase = 'idle';
    // Only our own user's stored session is ended; another tab's newer sign-in is left alone.
    try { await client.signOut({ onlyUser: uid }); } catch { /* already gone */ }
  }

  function localCounts() {
    const st = store.state;
    return Object.fromEntries(COUNTED.map((k) => [k, (st[k] ?? []).filter((r) => !r.isDemo).length]));
  }
  const total = (c) => Object.values(c).reduce((a, b) => a + b, 0);

  // The user has agreed (or there was nothing to ask): from here on this device's data is theirs.
  /** expectedUid: the user signIn()/resume() was given. Never read live: another tab may have switched it. */
  async function settle(expectedUid) {
    const uid = expectedUid;
    if (!uid || session()?.userId !== uid) throw staleError();
    const prev = readOwner();
    writeOwner(uid);
    if (!prev || prev.userId !== uid || (prev.origin ?? '') !== origin) {
      // New owner: cursors of other users/backends describe data that is no longer (only) theirs.
      forgetKeys(storage, (k) => k.startsWith(CURSOR_PREFIX) && k !== keyFor(uid));
    }
    const c = readCursor(uid);
    if (!c) writeCursor(uid, { tables: {} });
    lastAt = c?.at ?? null;
    me = { uid, origin };
    droppedUid = null;
    confirmed = true;
    pendingMerge = false;
    pendingForeign = false;
    pendingUid = null;
    pendingOwnerRaw = null;
    error = null;
    start();
    await schedule('sync');
  }

  const api = {
    status,
    info,
    signedIn,
    lastSyncedAt: () => lastAt,
    lastError: () => error,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    push: () => schedule('push'),
    pull: () => schedule('pull'),
    syncNow: () => schedule('sync'),
    exclusive,
    start,
    stop,

    /**
     * Sign in. On a device's first sign-in, if both this device and the cloud hold data, returns
     * {needsConfirm: true, local, remote} (live record counts) and syncs nothing until confirmMerge().
     * Otherwise syncs straight away and returns {needsConfirm: false}. Throws SyncError (auth/network/server).
     */
    async signIn(email, password) {
      gen++;
      stop();
      me = null;
      confirmed = false;
      pendingMerge = false;
      error = null;
      pendingForeign = false;
      pendingUid = null;
      pendingOwnerRaw = null;
      droppedUid = null;
      const s = await client.signIn(email, password);
      const local = localCounts();
      // Same synchronous step: the raw marker pinned below is exactly the one this decision used.
      const ownerRaw = storage.getItem(OWNER_KEY);
      const owner = readOwner();
      // Data on this device that belongs to a different account (or the same id on another backend)
      // is never merged or pushed without an explicit answer, whatever the cursor or cloud say.
      // "Data" means anything at all: live records, tombstones, syncable settings or queued changes.
      const ownerMismatch = !!owner && (owner.userId !== s.userId || (owner.origin ?? '') !== origin);
      let foreign = false;
      if (ownerMismatch) {
        const queued = (await store.outbox()).length;
        foreign = total(local) > 0 || queued > 0 || await store.hasAnyRecords();
      }
      if (foreign || (total(local) > 0 && !readCursor(s.userId))) {
        const remote = {};
        try {
          for (const k of COUNTED) remote[k] = await client.count(k, { uid: s.userId });
        } catch (e) {
          try { await client.signOut({ onlyUser: s.userId }); } catch { /* ignore */ }
          throw e;
        }
        if (foreign || total(remote) > 0) {
          pendingMerge = true;
          pendingForeign = foreign;
          pendingUid = s.userId;
          pendingOwnerRaw = ownerRaw;
          if (!stillPending()) { dropPending(); throw staleError(); }
          notify();
          return { needsConfirm: true, foreign, local, remote };
        }
      }
      await settle(s.userId);
      return { needsConfirm: false, foreign: false };
    },
    /**
     * Merge this device's data with the cloud copy. For another account's data (foreign) this is an
     * explicit "copy it into this account": every record is queued and the new account is pulled in full.
     */
    async confirmMerge() {
      if (!pendingMerge) throw staleError(); // dropped (or never asked): never a silent "success"
      assertPending();
      const uid = pendingUid;
      if (pendingForeign) {
        clearCursor(uid);
        await store.queueAll();
        assertPending();
      }
      assertPending(); // immediately before settle writes the owner marker
      await settle(uid);
    },
    /** "Erase this device first": wipe local data, then sync the signed-in account into an empty device. */
    async confirmEraseFirst() {
      if (!pendingMerge) throw staleError(); // dropped (or never asked): never a silent "success"
      assertPending();
      const uid = pendingUid;
      // Same user, and nobody else re-owned (or erased) the device since the question was asked.
      const check = assertPending;
      // Under the device's sync lock, so no tab's sync can write into the device while it is erased.
      await exclusive(async () => {
        check();
        forgetKeys(storage, (k) => k.startsWith(CURSOR_PREFIX));
        check();
        await store.eraseAll(); // if this fails the owner marker stays, so the data is still known as foreign
        forgetKeys(storage, (k) => k === OWNER_KEY);
        pendingOwnerRaw = null; // we removed it ourselves
      });
      assertPending();
      await settle(uid);
    },
    async cancelMerge() {
      if (!pendingMerge) return;
      // Another tab switched the session or owner: that session is theirs. Forget the question only.
      if (!stillPending()) { dropPending(); return; }
      await api.signOut();
    },

    /** Stop syncing on this device and forget its session and cursor. Local data stays. */
    async signOut() {
      gen++;
      stop();
      const s = session();
      // The user this tab was signed in as. If another tab has since stored a different user's
      // session, that session is theirs and stays.
      // Fall back to the stored user only if this tab never had a question dropped under it.
      const uid = me?.uid ?? pendingUid ?? droppedUid ?? s?.userId;
      droppedUid = null;
      me = null;
      confirmed = false;
      pendingMerge = false;
      pendingForeign = false;
      pendingUid = null;
      pendingOwnerRaw = null;
      phase = 'idle';
      error = null;
      lastAt = null;
      if (uid) clearCursor(uid);
      try { await client.signOut({ onlyUser: uid }); } catch { /* the local session is gone either way */ }
      notify();
    },

    /** At startup: carry on syncing if this device was signed in and its first merge was settled. */
    async resume() {
      const s = session();
      if (!s) return;
      const owner = readOwner();
      const owned = !!owner && owner.userId === s.userId && (owner.origin ?? '') === origin;
      // No cursor, or this device's data belongs to someone else: the merge question was never
      // answered for this user, so nothing may sync until they sign in and answer it.
      if (!owned || !readCursor(s.userId)) {
        try { await client.signOut({ onlyUser: s.userId }); } catch { /* ignore */ }
        notify();
        return;
      }
      await settle(s.userId);
    },
  };
  return api;
}

/** Why Import is unavailable right now, or null. A replace-import while syncing would fight the cloud copy. */
export function importBlockedMessage(sync) {
  return sync?.signedIn?.() ? 'Sign out of sync first, then import, then sign in again to merge with your cloud copy.' : null;
}

/**
 * "Erase all data on this device": sign out of sync first, forget every sync key (session, cursors, owner),
 * then wipe the local store. LOCAL ONLY: the cloud copy is untouched and comes back on the next sign-in.
 */
export async function eraseThisDevice(store, sync, storage = globalThis.localStorage) {
  if (sync) await sync.signOut();
  // Under the device's sync lock (waits for any tab's sync in flight); store.eraseAll also bumps the
  // erase generation, so a sync that started before it can't write afterwards even without Web Locks.
  const run = sync?.exclusive ?? ((fn) => fn());
  await run(async () => {
    forgetKeys(storage, (k) => k === SESSION_KEY || k.startsWith(CURSOR_PREFIX));
    await store.eraseAll();
    // Only after the data is gone: a failed erase must leave the owner marker (the data is still theirs).
    forgetKeys(storage, (k) => k.startsWith(SYNC_KEY_PREFIX));
  });
}

function forgetKeys(storage, match) {
  try {
    const keys = [];
    for (let i = 0; i < storage.length; i++) keys.push(storage.key(i));
    for (const k of keys) if (k && match(k)) storage.removeItem(k);
  } catch { /* storage blocked: nothing stored there either */ }
}
