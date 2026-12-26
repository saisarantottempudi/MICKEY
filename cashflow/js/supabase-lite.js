// A tiny Supabase client over plain fetch: just what sync needs, no third-party code.
//   Auth (GoTrue):   POST {url}/auth/v1/token?grant_type=password | refresh_token,
//                    POST {url}/auth/v1/logout?scope=local (ends this device's session only)
//   Data (PostgREST): GET/POST {url}/rest/v1/<table>, headers apikey + Authorization: Bearer <access token>
// Interface used by js/sync.js: signIn, signOut, session, refreshIfNeeded, select, selectIds, upsert, count.
// feed: the one row of calendar_feeds (js/calendar-feed.js); not a synced table, so not in TABLES.
// Every request has a timeout (opts.timeoutMs, default 20 s; a timeout is a retryable 'network' error)
// and refuses redirects (redirect: 'error'), so a token is never re-sent to another address.
//
// Session storage tradeoff: the session (access + refresh token, user id, email) is kept in
// localStorage under SESSION_KEY so sync survives reloads and works offline-first. Anything able to run
// script on this origin (XSS) could read it. Cashflow loads no third-party scripts and never puts user
// text into innerHTML, which keeps that surface small. The password is never stored. Tokens are never
// logged and never appear in error messages; the session is not part of export/backup, and sign-out or
// "Erase all data on this device" removes it.

export const SESSION_KEY = 'cashflow.sync.session';
export const PAGE_SIZE = 1000;
export const TABLES = Object.freeze(['accounts', 'entries', 'rules', 'goals', 'settings', 'habits', 'habit_logs', 'spaces', 'boards', 'tasks']);
const COLUMNS = 'id,data,updated_at,deleted_at,synced_at';
const REFRESH_MARGIN_MS = 60 * 1000;
export const TIMEOUT_MS = 20 * 1000;
const IDS_PER_REQUEST = 100;
// PostgREST filter value: always double-quoted, with " and \ escaped, so commas, dots, colons and
// parentheses in ids or timestamps can never change the filter's meaning.
const quote = (v) => `"${String(v).replace(/[\\"]/g, (c) => `\\${c}`)}"`;

/**
 * A REST call on a table the database doesn't have (schema.sql not re-run after an update added
 * tables): PostgREST answers 404 (PGRST205 "could not find the table") or Postgres 42P01.
 */
const MISSING_TABLE_CODES = new Set(['PGRST205', '42P01']);
const missingTable = (path, res) => path.startsWith('/rest/v1/') && (res.status === 404 || MISSING_TABLE_CODES.has(res.body?.code));

/** code: 'auth' (wrong email/password), 'session' (signed out / expired), 'network', 'server', 'schema' (table missing). */
export class SyncError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    if (status) this.status = status;
  }
}

export function createSupabaseLite({ url, anonKey, fetch: doFetch = globalThis.fetch?.bind(globalThis), storage = globalThis.localStorage, now = Date.now, timeoutMs = TIMEOUT_MS }) {
  if (typeof url !== 'string' || !url || typeof anonKey !== 'string' || !anonKey) throw new Error('supabase-lite needs url and anonKey');
  const base = url.replace(/\/+$/, '');
  const origin = new URL(base).origin;
  let refreshing = null; // one refresh at a time
  // Bumped by signIn/signOut: a refresh that started under an older epoch must not save or clear.
  let epoch = 0;
  // Tokens from a refresh that finished after the sign-out that was waiting for it: {from, tokens}.
  // Used only by that sign-out, and only if `from` is the refresh token of the session it ends.
  let orphan = null;
  let signingOutFrom = null; // refresh token of the session a sign-out in progress is ending

  // ------------------------------------------------------------ session (tokens stay in this closure)
  function load() {
    try {
      const s = JSON.parse(storage.getItem(SESSION_KEY));
      // A session belongs to one backend: one saved for another origin (e.g. the localhost test
      // override vs the real project) is never read, so its tokens are never sent elsewhere.
      return s && s.origin === origin && typeof s.access_token === 'string' && typeof s.refresh_token === 'string' && s.user?.id ? s : null;
    } catch { return null; }
  }
  const save = (s) => { try { storage.setItem(SESSION_KEY, JSON.stringify({ ...s, origin })); } catch { /* storage blocked */ } };
  const clear = () => { try { storage.removeItem(SESSION_KEY); } catch { /* ignore */ } };

  // prevUser: GoTrue may omit the user on a refresh reply, so keep the one we had.
  function fromTokenResponse(b, prevUser) {
    const user = b?.user?.id ? { id: b.user.id, email: b.user.email ?? '' } : prevUser;
    if (!b || typeof b.access_token !== 'string' || typeof b.refresh_token !== 'string' || !user) {
      throw new SyncError('server', 'The sync server sent an unexpected sign-in reply.');
    }
    const expiresAt = Number.isFinite(b.expires_at) ? b.expires_at * 1000 : now() + (Number(b.expires_in) || 3600) * 1000;
    return { access_token: b.access_token, refresh_token: b.refresh_token, expires_at: expiresAt, user };
  }

  // ------------------------------------------------------------ fetch wrapper (never leaks tokens)
  const unreachable = () => new SyncError('network', 'Can’t reach the sync server.');
  /**
   * One request, body included, settled within timeoutMs whatever the fetch does (aborted, then
   * 'network'). Resolves {ok, status, headers, body}: body is the parsed JSON reply, or null.
   */
  async function send(path, { method = 'GET', headers = {}, body } = {}) {
    const ctl = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(unreachable()); }, timeoutMs); });
    try {
      return await Promise.race([(async () => {
        const res = await doFetch(`${base}${path}`, {
          method, headers: { apikey: anonKey, ...headers }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: ctl.signal,
        });
        let parsed = null;
        try { const text = await res.text(); parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
        return { ok: res.ok, status: res.status, headers: res.headers, body: parsed };
      })(), timeout]);
    } catch {
      // The underlying error is dropped on purpose: it may quote the request.
      throw unreachable();
    } finally {
      clearTimeout(timer);
    }
  }

  async function tokenRequest(grant, body, prevUser) {
    const res = await send(`/auth/v1/token?grant_type=${grant}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    if (res.ok) return fromTokenResponse(res.body, prevUser);
    if (grant === 'password' && (res.status === 400 || res.status === 401)) throw new SyncError('auth', 'Email or password is wrong.', res.status);
    // Only an invalid/revoked refresh token ends the session; 429, 5xx etc. are retried later.
    if (grant === 'refresh_token' && (res.status === 400 || res.status === 401)) {
      throw new SyncError('session', 'Your sign-in has expired. Sign in again to keep syncing.', res.status);
    }
    throw new SyncError('server', `The sync server had a problem (HTTP ${res.status}).`, res.status);
  }

  const revoke = (token) => send('/auth/v1/logout?scope=local', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  // A refresh result whose session was ended (sign-out) or replaced (sign-in) while it was in flight:
  // handed to the sign-out that is waiting for it, otherwise revoked straight away.
  function superseded(from, tokens) {
    if (signingOutFrom !== null && signingOutFrom === from) orphan = { from, tokens };
    else void revoke(tokens.access_token);
  }

  /**
   * Refresh the stored session (one at a time). Only the session this refresh started from may be
   * replaced or cleared:
   *   - signed out / signed in meanwhile (epoch changed): the result is superseded, SyncError('session')
   *   - another tab refreshed meanwhile (a different refresh token is stored): that newer session is
   *     adopted, whatever our own request returned. Our result is a sibling token of the same session
   *     and is dropped, never revoked (revoking would end the other tab's session too).
   */
  function refresh() {
    refreshing ??= (async () => {
      const s = load();
      if (!s) throw new SyncError('session', 'You’re signed out of sync.');
      const myEpoch = epoch;
      const sent = s.refresh_token;
      let next = null;
      let failure = null;
      try {
        next = await tokenRequest('refresh_token', { refresh_token: sent }, s.user);
      } catch (e) { failure = e; }
      if (epoch !== myEpoch) {
        if (next) superseded(sent, next);
        throw new SyncError('session', 'You’re signed out of sync.');
      }
      const stored = load();
      if (stored && stored.refresh_token !== sent) {
        // Another tab refreshed (same user: adopt theirs) or signed in as someone else (never adopt or
        // clear that session; our fresh token belongs to the old user's session, so revoke it).
        if (stored.user.id === s.user.id) return stored;
        if (next) void revoke(next.access_token);
        throw new SyncError('session', 'You’re signed out of sync.');
      }
      if (!stored) { // signed out in another tab
        if (next) void revoke(next.access_token);
        throw new SyncError('session', 'You’re signed out of sync.');
      }
      if (failure) {
        if (failure.code === 'session') clear();
        throw failure;
      }
      save(next);
      return next;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  // uid: the user the caller (sync) confirmed. If the stored session now belongs to someone else
  // (another tab signed in), nothing is sent: SyncError('stale').
  const stale = () => new SyncError('stale', 'The signed-in user changed.');
  async function authed(path, opts = {}, uid) {
    const pre = load();
    if (uid && pre && pre.user.id !== uid) throw stale();
    let s = await client.refreshIfNeeded();
    if (uid && s.user.id !== uid) throw stale();
    let res = await send(path, { ...opts, headers: { ...opts.headers, Authorization: `Bearer ${s.access_token}` } });
    if (res.status === 401) {
      s = await refresh(); // once
      if (uid && s.user.id !== uid) throw stale();
      res = await send(path, { ...opts, headers: { ...opts.headers, Authorization: `Bearer ${s.access_token}` } });
      if (res.status === 401) {
        if (load()?.access_token === s.access_token) clear();
        throw new SyncError('session', 'Your sign-in has expired. Sign in again to keep syncing.', 401);
      }
    }
    if (!res.ok && missingTable(path, res)) throw new SyncError('schema', 'A sync table is missing on the server.', res.status);
    if (!res.ok) throw new SyncError('server', `The sync server had a problem (HTTP ${res.status}).`, res.status);
    return res;
  }

  const checkTable = (t) => { if (!TABLES.includes(t)) throw new SyncError('server', `Unknown sync table: ${String(t).slice(0, 20)}`); };

  async function feedRow(method, uid, { own = false, query = {}, body, prefer = '' }) {
    const q = new URLSearchParams({ select: 'include_notes,created_at', ...(own ? { user_id: `eq.${uid}` } : {}), ...query });
    const headers = body ? { 'Content-Type': 'application/json', Prefer: `${prefer}return=representation` } : { Accept: 'application/json' };
    const rows = (await authed(`/rest/v1/calendar_feeds?${q}`, { method, headers, body }, uid)).body;
    if (!Array.isArray(rows)) throw new SyncError('server', 'The sync server sent an unexpected reply.');
    return rows[0] ?? null;
  }

  const client = {
    /** {userId, email} of the signed-in user, or null. Tokens are never returned. */
    session() {
      const s = load();
      return s ? { userId: s.user.id, email: s.user.email } : null;
    },

    /** The backend origin this client (and its stored session) is bound to. */
    origin,

    async signIn(email, password) {
      epoch++;
      orphan = null;
      const s = await tokenRequest('password', { email, password });
      epoch++; // a refresh that started during this sign-in is superseded too
      save(s);
      return client.session();
    },

    /**
     * onlyUser: end the stored session only if it belongs to this user.
     * Ends this device's session on the server when reachable (scope=local: other devices stay signed
     * in); the local session is always removed. A refresh in flight can't save any more (epoch); it is
     * awaited so its fresh token can be revoked too (the old access token may be the expired one).
     */
    async signOut({ onlyUser } = {}) {
      const s = load();
      // Another tab has signed in as someone else since: that session is theirs, leave it.
      if (onlyUser && s && s.user.id !== onlyUser) return;
      epoch++;
      clear();
      signingOutFrom = s ? s.refresh_token : null;
      if (refreshing) { try { await refreshing; } catch { /* superseded */ } }
      const extra = s && orphan?.from === s.refresh_token ? orphan.tokens.access_token : null;
      orphan = null;
      signingOutFrom = null;
      // Clear again (a refresh may have finished meanwhile), but only the session being ended: one
      // another tab stored since (other user, or a fresh sign-in) is theirs.
      const now = load();
      if (now && s && now.user.id === s.user.id && now.refresh_token === s.refresh_token) clear();
      for (const token of new Set([s?.access_token, extra].filter(Boolean))) await revoke(token); // offline: tokens expire on their own
    },

    /** The current session, refreshed first if it expires within a minute. Throws SyncError('session'). */
    async refreshIfNeeded() {
      const s = load();
      if (!s) throw new SyncError('session', 'You’re signed out of sync.');
      return s.expires_at - REFRESH_MARGIN_MS <= now() ? refresh() : s;
    },

    /**
     * Every row of `table` (RLS: the user's own) with synced_at >= since, ordered by (synced_at, id) and
     * paged by keyset on that pair (never offset), so rows written between pages are neither skipped
     * nor repeated by the paging itself. The raw synced_at text of the last row is sent back unchanged
     * (it has microseconds that a JS Date would lose).
     */
    async select(table, { since, uid } = {}) {
      checkTable(table);
      const rows = [];
      for (let after = null; ;) {
        const q = new URLSearchParams({ select: COLUMNS, order: 'synced_at.asc,id.asc', limit: String(PAGE_SIZE) });
        if (since) q.set('synced_at', `gte.${since}`);
        if (after) q.set('or', `(synced_at.gt.${quote(after.synced_at)},and(synced_at.eq.${quote(after.synced_at)},id.gt.${quote(after.id)}))`);
        const page = (await authed(`/rest/v1/${table}?${q}`, { headers: { Accept: 'application/json' } }, uid)).body;
        if (!Array.isArray(page)) throw new SyncError('server', 'The sync server sent an unexpected reply.');
        rows.push(...page);
        if (page.length < PAGE_SIZE) return rows;
        after = page.at(-1);
        if (!after || typeof after.synced_at !== 'string' || typeof after.id !== 'string') throw new SyncError('server', 'The sync server sent an unexpected reply.');
      }
    },

    /** The current server rows of `table` with these ids (any that exist), at most 100 ids per request. */
    async selectIds(table, ids, { uid } = {}) {
      checkTable(table);
      const rows = [];
      for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
        const q = new URLSearchParams({ select: COLUMNS, id: `in.(${ids.slice(i, i + IDS_PER_REQUEST).map(quote).join(',')})` });
        const page = (await authed(`/rest/v1/${table}?${q}`, { headers: { Accept: 'application/json' } }, uid)).body;
        if (!Array.isArray(page)) throw new SyncError('server', 'The sync server sent an unexpected reply.');
        rows.push(...page);
      }
      return rows;
    },

    /**
     * Insert-or-update rows by (user_id, id). Returns the rows the server actually wrote: the trigger in
     * schema.sql silently skips a row older than the stored one, and that row is absent from the reply.
     */
    async upsert(table, rows, { uid } = {}) {
      checkTable(table);
      if (!rows.length) return [];
      const { userId } = client.session() ?? {};
      if (uid && userId !== uid) throw stale();
      const q = new URLSearchParams({ on_conflict: 'user_id,id', select: COLUMNS });
      const res = await authed(`/rest/v1/${table}?${q}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=representation' },
        body: rows.map((r) => ({ ...r, user_id: userId })),
      }, uid);
      if (!Array.isArray(res.body)) throw new SyncError('server', 'The sync server sent an unexpected reply.');
      return res.body;
    },

    /** Number of live (not deleted) rows in `table`. */
    async count(table, { uid } = {}) {
      checkTable(table);
      const q = new URLSearchParams({ select: 'id', deleted_at: 'is.null', limit: '1' });
      const res = await authed(`/rest/v1/${table}?${q}`, { headers: { Prefer: 'count=exact' } }, uid);
      const total = Number((res.headers.get('Content-Range') ?? '').split('/')[1]);
      return Number.isFinite(total) ? total : 0;
    },

    /**
     * The user's own row of calendar_feeds. Each call takes {uid} and resolves the row as it is now
     * ({include_notes, created_at}), or null if there is none.
     */
    feed: {
      get: ({ uid }) => feedRow('GET', uid, { own: true }),
      /** Fails with status 409 if there already is a row. */
      insert: (row, { uid }) => feedRow('POST', uid, { body: { ...row, user_id: uid } }),
      /** Replaces the given columns of the row, or makes it. */
      replace: (row, { uid }) => feedRow('POST', uid, { body: { ...row, user_id: uid }, query: { on_conflict: 'user_id' }, prefer: 'resolution=merge-duplicates,' }),
      patch: (cols, { uid }) => feedRow('PATCH', uid, { own: true, body: cols }),
      async remove({ uid }) {
        await authed(`/rest/v1/calendar_feeds?${new URLSearchParams({ user_id: `eq.${uid}` })}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }, uid);
      },
    },
  };
  return client;
}
