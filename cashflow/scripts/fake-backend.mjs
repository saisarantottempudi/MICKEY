// In-memory stand-in for the Supabase project in supabase/schema.sql. NOT shipped; tests and
// scripts/fake-supabase.mjs only. It mirrors the server rules sync relies on (cashflow_sync_guard):
//   - rows are keyed by (user_id, id); a user only ever sees or writes their own rows (RLS)
//   - updated_at is capped at server now + 5 minutes (bogus future clocks can't win for long)
//   - an update whose (capped) updated_at is older than the stored row's (also capped at now + 5 min)
//     is skipped and returns nothing, like the trigger's `return null`
//   - synced_at is set by the server on every accepted write, strictly increasing (pull cursor)
//   - upsert returns only the rows it actually wrote (Prefer: return=representation)
//   - select pages by keyset on (synced_at, id), never by offset
// Known divergences from real Postgres (documented in supabase/schema.sql): synced_at here is
// millisecond ISO text and commits are instant (no commit-order skew); ids compare by code point,
// Postgres by the column's collation (consistent with its own ORDER BY, which is all paging needs).
export const FAKE_TABLES = ['accounts', 'entries', 'rules', 'goals', 'settings', 'habits', 'habit_logs', 'spaces', 'boards', 'tasks'];
export const FUTURE_CAP_MS = 5 * 60 * 1000;

export function createFakeBackend({ now = () => Date.now() } = {}) {
  const users = new Map(); // email -> {id, password}
  const tables = Object.fromEntries(FAKE_TABLES.map((t) => [t, new Map()]));
  const feeds = new Map(); // calendar_feeds: user id -> row
  let lastSynced = 0;
  let nextUser = 1;
  const iso = (ms) => new Date(ms).toISOString();
  const table = (t) => {
    if (!tables[t]) throw Object.assign(new Error(`unknown table ${t}`), { status: 404 });
    return tables[t];
  };
  const strip = ({ user_id: _u, ...r }) => structuredClone(r); // COLUMNS never include user_id
  const byKeyset = (a, b) => (Date.parse(a.synced_at) - Date.parse(b.synced_at)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  return {
    tables,
    addUser(email, password) {
      const id = `00000000-0000-4000-8000-${String(nextUser++).padStart(12, '0')}`;
      users.set(email, { id, password });
      return id;
    },
    authenticate(email, password) {
      const u = users.get(email);
      return u && u.password === password ? { id: u.id, email } : null;
    },
    /** Returns the rows written (without user_id), in input order; skipped (older) rows are left out. */
    upsert(userId, t, rows) {
      const m = table(t);
      const written = [];
      for (const row of rows) {
        if (row.user_id != null && row.user_id !== userId) throw Object.assign(new Error('new row violates row-level security policy'), { status: 403 });
        const cap = now() + FUTURE_CAP_MS;
        const ms = Math.min(Date.parse(row.updated_at), cap);
        if (typeof row.id !== 'string' || !Number.isFinite(ms) || row.data == null) throw Object.assign(new Error('bad row'), { status: 400 });
        const key = `${userId}|${row.id}`;
        const old = m.get(key);
        if (old && ms < Math.min(Date.parse(old.updated_at), cap)) continue; // older write: keep the newer row
        lastSynced = Math.max(now(), lastSynced + 1);
        const rec = {
          user_id: userId, id: row.id, data: structuredClone(row.data), updated_at: iso(ms),
          deleted_at: row.deleted_at ?? null, synced_at: iso(lastSynced),
        };
        m.set(key, rec);
        written.push(strip(rec));
      }
      return written;
    },
    /**
     * Rows of user, oldest synced first. since: synced_at >= since. after: {synced_at, id} keyset
     * (strictly after that row). ids: only these ids. liveOnly: deleted_at is null.
     */
    select(userId, t, { since, after, limit = Infinity, ids, liveOnly = false } = {}) {
      const s = since ? Date.parse(since) : -Infinity;
      const want = ids ? new Set(ids) : null;
      return [...table(t).values()]
        .filter((r) => r.user_id === userId && Date.parse(r.synced_at) >= s && (!want || want.has(r.id)) && (!liveOnly || !r.deleted_at))
        .filter((r) => !after || byKeyset(r, after) > 0)
        .sort(byKeyset)
        .slice(0, limit)
        .map(strip);
    },
    /** calendar_feeds: one row per user (user_id is the key), token_hash required and unique. Not a synced table. */
    feeds: {
      get: (userId) => structuredClone(feeds.get(userId) ?? null),
      byHash: (hash) => structuredClone([...feeds.values()].find((f) => f.token_hash === hash) ?? null),
      /** merge: update the user's existing row (upsert); otherwise a second row is a conflict. */
      put(userId, row, { merge = false } = {}) {
        const old = feeds.get(userId);
        if (row?.user_id != null && row.user_id !== userId) throw Object.assign(new Error('new row violates row-level security policy'), { status: 403 });
        if (typeof row?.token_hash !== 'string') throw Object.assign(new Error('null value in column "token_hash"'), { status: 400 });
        if ((old && !merge) || [...feeds].some(([u, f]) => u !== userId && f.token_hash === row.token_hash)) throw Object.assign(new Error('duplicate key value'), { status: 409 });
        const rec = { include_notes: false, created_at: iso(now()), ...old, ...row, user_id: userId };
        feeds.set(userId, rec);
        return structuredClone(rec);
      },
      delete: (userId) => feeds.delete(userId),
    },
    count(userId, t) {
      return [...table(t).values()].filter((r) => r.user_id === userId && !r.deleted_at).length;
    },
  };
}
