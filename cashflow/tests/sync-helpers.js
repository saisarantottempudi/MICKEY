// Shared fakes for the sync tests (not a test file itself). No network anywhere: the fake client
// calls the in-memory backend (scripts/fake-backend.mjs) directly.
import 'fake-indexeddb/auto';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';
import { createSync } from '../js/sync.js';
import { SyncError, SESSION_KEY } from '../js/supabase-lite.js';
import { createFakeBackend } from '../scripts/fake-backend.mjs';

export const EMAIL = 'tester@example.test';
export const EMAIL_B = 'other@example.test';
export const ORIGIN = 'https://fakeproject.supabase.co';
export const PW = 'fake-password-not-real';
export const PAGE = 1000;

let n = 0;
export const newStore = async (opts) => createStore(await openDb(`sync-${++n}-${Math.random()}`), opts);
export const memStorage = () => {
  const m = new Map();
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
    key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
};

/**
 * Fake client implementing the interface js/sync.js uses, backed by the in-memory backend. Like
 * supabase-lite, its session lives in `storage` under SESSION_KEY, so tabs sharing a storage share it.
 * Data calls take {uid}: if the stored session is no longer that user, they fail with SyncError('stale').
 */
export function fakeClient(backend, { signedIn = false, storage = memStorage() } = {}) {
  const read = () => { try { const v = JSON.parse(storage.getItem(SESSION_KEY)); return v?.id ? v : null; } catch { return null; } };
  const write = (u) => storage.setItem(SESSION_KEY, JSON.stringify({ id: u.id, email: u.email }));
  if (signedIn) write(backend.authenticate(EMAIL, PW));
  let inflight = 0;
  const c = {
    calls: [], hooks: {}, maxInflight: 0, storage, origin: ORIGIN,
    session: () => { const s = read(); return s ? { userId: s.id, email: s.email } : null; },
    async signIn(email, password) {
      c.calls.push({ kind: 'signIn' });
      const u = backend.authenticate(email, password);
      if (!u) throw new SyncError('auth', 'Email or password is wrong.');
      write(u);
      return c.session();
    },
    /** onlyUser: leave a session that belongs to someone else alone (another tab signed in as them). */
    async signOut({ onlyUser } = {}) {
      c.calls.push({ kind: 'signOut' });
      if (onlyUser && read()?.id !== onlyUser) return;
      storage.removeItem(SESSION_KEY);
    },
    async refreshIfNeeded() { if (!read()) throw new SyncError('session', 'signed out'); return {}; },
    async select(table, { since, uid } = {}) {
      const rows = [];
      for (let after; ;) {
        const page = await c.req('select', table, (u) => backend.select(u.id, table, { since, after, limit: PAGE }), { since, uid });
        rows.push(...page);
        if (page.length < PAGE) return rows;
        after = page.at(-1);
      }
    },
    selectIds: (table, ids, { uid } = {}) => c.req('selectIds', table, (u) => backend.select(u.id, table, { ids }), { size: ids.length, uid }),
    // Like PostgREST with Prefer: return=representation: only the rows the trigger let through come back.
    upsert: (table, rows, { uid } = {}) => c.req('upsert', table, (u) => backend.upsert(u.id, table, rows.map((r) => ({ ...r, user_id: u.id }))), { size: rows.length, uid }),
    count: (table, { uid } = {}) => c.req('count', table, (u) => backend.count(u.id, table), { uid }),
    async req(kind, table, fn, extra = {}) {
      c.calls.push({ kind, table, ...extra }); // recorded even if refused: counts attempts
      const sess = read();
      if (!sess) throw new SyncError('session', 'signed out');
      if (extra.uid && sess.id !== extra.uid && !c.ignoreUid) throw new SyncError('stale', 'session changed');
      const u = sess; // a request already sent completes even if the user signs out meanwhile
      inflight++;
      c.maxInflight = Math.max(c.maxInflight, inflight);
      try {
        await new Promise((r) => setImmediate(r));
        await c.hooks.before?.(kind, table, c.calls.length);
        return fn(u);
      } finally { inflight--; }
    },
    reqs: (kind) => c.calls.filter((x) => x.kind === kind),
  };
  return c;
}

/** Manual timers + event targets standing in for window/document. */
export function fakeEnv({ online = true } = {}) {
  let id = 0;
  const timers = new Map();
  const env = {
    online,
    win: new EventTarget(),
    doc: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    timers,
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms, repeat: false }); return id; },
    clearTimeout: (i) => timers.delete(i),
    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, repeat: true }); return id; },
    clearInterval: (i) => timers.delete(i),
    /** Run every pending timer with the given delay once. */
    fire(ms) {
      for (const [k, t] of [...timers]) if (t.ms === ms) { if (!t.repeat) timers.delete(k); t.fn(); }
    },
  };
  return env;
}

export async function device(backend, { signedIn = true, env = fakeEnv(), storage, storeNow, syncNow, dbName, locks, channel } = {}) {
  const store = await createStore(await openDb(dbName ?? `sync-${++n}-${Math.random()}`), { ...(storeNow ? { now: storeNow } : {}), channel });
  const client = fakeClient(backend, { signedIn: false, storage });
  const sync = createSync(client, store, {
    ...(syncNow ? { now: syncNow } : {}), locks: locks ?? null,
    storage: client.storage, isOnline: () => env.online, win: env.win, doc: env.doc,
    setTimeout: env.setTimeout, clearTimeout: env.clearTimeout, setInterval: env.setInterval, clearInterval: env.clearInterval,
  });
  if (signedIn) {
    const r = await sync.signIn(EMAIL, PW);
    if (r.needsConfirm) await sync.confirmMerge();
  }
  return { store, client, sync, env };
}
export const backendWithUser = (opts) => { const b = createFakeBackend(opts); b.addUser(EMAIL, PW); return b; };
export const acct = (o = {}) => ({ name: 'Acc', type: 'current', currency: 'GBP', openingBalance: 0, ...o });
export const spend = (accountId, o = {}) => ({ kind: 'spend', date: '2027-01-05', accountId, amount: 500, currency: 'GBP', ...o });
export const settle = () => new Promise((r) => setTimeout(r, 0));
export const later = (ms = 2) => new Promise((r) => setTimeout(r, ms));
export const snapshot = (s) => JSON.stringify(['accounts', 'entries', 'rules', 'goals'].map((k) => [...s.state[k]].sort((a, b) => a.id.localeCompare(b.id)))
  .concat([{ ...s.state.settings, rates: undefined }]));

