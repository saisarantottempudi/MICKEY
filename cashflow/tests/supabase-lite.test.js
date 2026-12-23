// js/supabase-lite.js against an injected fake fetch: URLs, headers, bodies, error mapping, refresh,
// and that tokens/passwords never leak into storage keys other than the session, errors or logs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseLite, SESSION_KEY, SyncError, PAGE_SIZE } from '../js/supabase-lite.js';

const URL0 = 'https://abcdefgh.supabase.co';
const KEY = 'anon-test-key';
const ACCESS = 'access-AAA-secret';
const ACCESS2 = 'access-BBB-secret';
const REFRESH = 'refresh-RRR-secret';
const REFRESH2 = 'refresh-SSS-secret';
const PASSWORD = 'pw-fake-123';

const memStorage = () => {
  const m = new Map();
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
const json = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const tokenBody = (access = ACCESS, refresh = REFRESH, expiresIn = 3600) => ({
  access_token: access, refresh_token: refresh, expires_in: expiresIn, token_type: 'bearer', user: { id: 'user-1', email: 'a@example.test' },
});

/** fake fetch: handler(url, init, n) -> Response | throws. Records every call. */
function fakeFetch(handler) {
  const calls = [];
  const f = async (url, init = {}) => {
    const c = { url: String(url), method: init.method ?? 'GET', headers: { ...init.headers }, body: init.body ?? null, redirect: init.redirect, signal: init.signal };
    calls.push(c);
    return handler(c, calls.length);
  };
  f.calls = calls;
  return f;
}

let clock = Date.parse('2027-01-10T12:00:00Z');
const now = () => clock;

const sessionJson = (access = ACCESS, refresh = REFRESH) => JSON.stringify({ origin: URL0, access_token: access, refresh_token: refresh, expires_at: clock + 3600e3, user: { id: 'user-1', email: 'a@example.test' } });
function signedInClient(handler, storage = memStorage(), opts = {}) {
  storage.setItem(SESSION_KEY, sessionJson());
  const fetch = fakeFetch(handler);
  return { c: createSupabaseLite({ url: URL0, anonKey: KEY, fetch, storage, now, ...opts }), fetch, storage };
}

/** Collect every console call made while fn runs. */
async function captureConsole(fn) {
  const seen = [];
  const orig = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) {
    orig[k] = console[k];
    console[k] = (...a) => seen.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  }
  try { await fn(); } finally { Object.assign(console, orig); }
  return seen.join('\n');
}
const leaks = (text) => [ACCESS, ACCESS2, REFRESH, REFRESH2, PASSWORD].filter((t) => text.includes(t));

test('signIn: password grant URL, apikey header, JSON body; session saved under one key without the password', async () => {
  const storage = memStorage();
  const fetch = fakeFetch(() => json(200, tokenBody()));
  const c = createSupabaseLite({ url: URL0, anonKey: KEY, fetch, storage, now });
  assert.equal(c.session(), null);
  const s = await c.signIn('a@example.test', PASSWORD);
  assert.deepEqual(s, { userId: 'user-1', email: 'a@example.test' });
  const [call] = fetch.calls;
  assert.equal(call.url, `${URL0}/auth/v1/token?grant_type=password`);
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.apikey, KEY);
  assert.equal(call.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(call.body), { email: 'a@example.test', password: PASSWORD });
  assert.deepEqual([...storage.m.keys()], [SESSION_KEY]);
  assert.ok(!storage.m.get(SESSION_KEY).includes(PASSWORD));
  assert.deepEqual(c.session(), { userId: 'user-1', email: 'a@example.test' }, 'session() exposes no tokens');
});

test('signIn: wrong credentials -> SyncError auth with a friendly message; nothing stored or leaked', async () => {
  const storage = memStorage();
  const fetch = fakeFetch(() => json(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' }));
  const c = createSupabaseLite({ url: URL0, anonKey: KEY, fetch, storage, now });
  let e;
  const logs = await captureConsole(async () => { e = await c.signIn('a@example.test', PASSWORD).catch((x) => x); });
  assert.ok(e instanceof SyncError);
  assert.equal(e.code, 'auth');
  assert.deepEqual(leaks(`${e.message} ${e.stack} ${JSON.stringify(e)} ${logs}`), []);
  assert.equal(storage.m.size, 0);
});

test('select: REST URL, filters, auth headers, and keyset pagination (synced_at, id) in bounded requests', async () => {
  const total = 2 * PAGE_SIZE + 500;
  // Server rows in (synced_at, id) order; several share one synced_at, and ids need quoting.
  const all = Array.from({ length: total }, (_, i) => ({ id: `r,"${String(i).padStart(5, '0')}`, synced_at: `2027-01-01T00:00:${String(Math.floor(i / 700)).padStart(2, '0')}.123456+00:00` }));
  const { c, fetch } = signedInClient((call) => {
    const u = new URL(call.url);
    let rows = all;
    const or = u.searchParams.get('or');
    if (or) {
      const m = or.match(/^\(synced_at\.gt\."([^"]*)",and\(synced_at\.eq\."([^"]*)",id\.gt\."((?:[^"\\]|\\.)*)"\)\)$/);
      assert.ok(m, or);
      assert.equal(m[1], m[2]);
      const id = m[3].replace(/\\(.)/g, '$1');
      rows = all.filter((r) => r.synced_at > m[1] || (r.synced_at === m[1] && r.id > id));
    }
    return json(200, rows.slice(0, Number(u.searchParams.get('limit'))));
  });
  const rows = await c.select('entries', { since: '2027-01-01T00:00:00.000Z' });
  assert.equal(rows.length, total);
  assert.deepEqual(rows.map((r) => r.id), all.map((r) => r.id), 'every row exactly once, in order');
  assert.equal(fetch.calls.length, 3);
  const u = new URL(fetch.calls[0].url);
  assert.equal(u.origin + u.pathname, `${URL0}/rest/v1/entries`);
  assert.equal(u.searchParams.get('select'), 'id,data,updated_at,deleted_at,synced_at');
  assert.equal(u.searchParams.get('order'), 'synced_at.asc,id.asc');
  assert.equal(u.searchParams.get('synced_at'), 'gte.2027-01-01T00:00:00.000Z');
  assert.equal(u.searchParams.get('limit'), String(PAGE_SIZE));
  assert.equal(u.searchParams.get('or'), null, 'first page has no keyset');
  for (const call of fetch.calls) assert.equal(new URL(call.url).searchParams.get('offset'), null, 'never offset paging');
  const last = all[PAGE_SIZE - 1];
  const second = new URL(fetch.calls[1].url);
  assert.equal(second.searchParams.get('or'), `(synced_at.gt."${last.synced_at}",and(synced_at.eq."${last.synced_at}",id.gt."r,\\"${String(PAGE_SIZE - 1).padStart(5, '0')}"))`);
  assert.equal(second.searchParams.get('synced_at'), 'gte.2027-01-01T00:00:00.000Z', 'the since filter stays on every page');
  assert.match(fetch.calls[1].url, /synced_at\.gt\.%22/, 'the value is URL-encoded');
  assert.equal(fetch.calls[0].headers.apikey, KEY);
  assert.equal(fetch.calls[0].headers.Authorization, `Bearer ${ACCESS}`);
  // No cursor -> no filter.
  await c.select('accounts');
  assert.equal(new URL(fetch.calls.at(-1).url).searchParams.get('synced_at'), null);
});

test('select: a page whose last row lacks synced_at or id is refused (no endless or skipping loop)', async () => {
  const { c } = signedInClient(() => json(200, Array.from({ length: PAGE_SIZE }, () => ({ id: 'x' }))));
  const e = await c.select('entries').catch((x) => x);
  assert.equal(e.code, 'server');
});

test('selectIds: id=in.(...) with every id quoted and escaped; chunked; unknown table refused', async () => {
  const { c, fetch } = signedInClient(() => json(200, [{ id: 'a' }]));
  const rows = await c.selectIds('settings', ['a', 'b"c', 'd\\e,f']);
  assert.deepEqual(rows, [{ id: 'a' }]);
  const u = new URL(fetch.calls[0].url);
  assert.equal(u.pathname, '/rest/v1/settings');
  assert.equal(u.searchParams.get('id'), 'in.("a","b\\"c","d\\\\e,f")');
  assert.equal(u.searchParams.get('select'), 'id,data,updated_at,deleted_at,synced_at');
  fetch.calls.length = 0;
  await c.selectIds('entries', Array.from({ length: 250 }, (_, i) => `id${i}`));
  assert.equal(fetch.calls.length, 3, 'at most 100 ids per request');
  assert.deepEqual(await c.selectIds('entries', []), []);
  await assert.rejects(c.selectIds('users', ['x']), /table/);
});

test('select rejects unknown tables (no request)', async () => {
  const { c, fetch } = signedInClient(() => json(200, []));
  await assert.rejects(c.select('users'), /table/);
  assert.equal(fetch.calls.length, 0);
});

test('upsert: POST with on_conflict=user_id,id, merge-duplicates and return=representation; returns the rows written', async () => {
  const { c, fetch } = signedInClient(() => json(201, [{ id: 'g1', updated_at: 'x' }]));
  const out = await c.upsert('goals', [{ id: 'g1', data: { id: 'g1' }, updated_at: 'x', deleted_at: null }]);
  assert.deepEqual(out, [{ id: 'g1', updated_at: 'x' }]);
  const [call] = fetch.calls;
  const u = new URL(call.url);
  assert.equal(call.method, 'POST');
  assert.equal(u.pathname, '/rest/v1/goals');
  assert.equal(u.searchParams.get('on_conflict'), 'user_id,id');
  assert.equal(u.searchParams.get('select'), 'id,data,updated_at,deleted_at,synced_at');
  assert.match(call.headers.Prefer, /resolution=merge-duplicates/);
  assert.match(call.headers.Prefer, /return=representation/);
  assert.doesNotMatch(call.headers.Prefer, /return=minimal/);
  assert.deepEqual(JSON.parse(call.body), [{ id: 'g1', data: { id: 'g1' }, updated_at: 'x', deleted_at: null, user_id: 'user-1' }]);
  assert.deepEqual(await c.upsert('goals', []), []);
  assert.equal(fetch.calls.length, 1, 'empty upsert makes no request');
  const { c: bad } = signedInClient(() => new Response(null, { status: 201 }));
  assert.equal((await bad.upsert('goals', [{ id: 'g1' }]).catch((e) => e)).code, 'server', 'no representation -> not confirmed');
});

test('401 -> refresh once with the refresh token, retry with the new token, session updated', async () => {
  const { c, fetch, storage } = signedInClient((call) => {
    if (call.url.includes('/auth/v1/token')) return json(200, tokenBody(ACCESS2, REFRESH2));
    return call.headers.Authorization === `Bearer ${ACCESS}` ? json(401, { message: 'JWT expired' }) : json(200, [{ id: 'ok' }]);
  });
  const rows = await c.select('accounts');
  assert.deepEqual(rows, [{ id: 'ok' }]);
  assert.equal(fetch.calls.length, 3);
  const refresh = fetch.calls[1];
  assert.equal(refresh.url, `${URL0}/auth/v1/token?grant_type=refresh_token`);
  assert.deepEqual(JSON.parse(refresh.body), { refresh_token: REFRESH });
  assert.equal(fetch.calls[2].headers.Authorization, `Bearer ${ACCESS2}`);
  assert.match(storage.m.get(SESSION_KEY), new RegExp(REFRESH2));
});

test('401 twice -> refresh happens only once, then SyncError session and the session is cleared', async () => {
  const { c, fetch, storage } = signedInClient((call) => (call.url.includes('/auth/v1/token') ? json(200, tokenBody(ACCESS2, REFRESH2)) : json(401, {})));
  let e;
  const logs = await captureConsole(async () => { e = await c.select('accounts').catch((x) => x); });
  assert.equal(e.code, 'session');
  assert.equal(fetch.calls.filter((x) => x.url.includes('grant_type=refresh_token')).length, 1);
  assert.equal(storage.m.has(SESSION_KEY), false);
  assert.equal(c.session(), null);
  assert.deepEqual(leaks(`${e.message} ${e.stack} ${JSON.stringify(e)} ${logs}`), []);
});

test('refresh rejected (revoked) -> session cleared, SyncError session, no token in the error', async () => {
  const { c, storage } = signedInClient((call) => (call.url.includes('/auth/v1/token') ? json(400, { error: 'invalid_grant', refresh: REFRESH }) : json(401, {})));
  const e = await c.select('accounts').catch((x) => x);
  assert.equal(e.code, 'session');
  assert.equal(storage.m.has(SESSION_KEY), false);
  assert.deepEqual(leaks(`${e.message} ${e.stack}`), []);
});

test('refreshIfNeeded: an expired token is refreshed before the request', async () => {
  const storage = memStorage();
  const { c, fetch } = signedInClient((call) => (call.url.includes('/auth/v1/token') ? json(200, tokenBody(ACCESS2, REFRESH2)) : json(200, [])), storage);
  clock += 2 * 3600e3; // past expiry
  await c.select('rules');
  assert.equal(fetch.calls[0].url, `${URL0}/auth/v1/token?grant_type=refresh_token`);
  assert.equal(fetch.calls[1].headers.Authorization, `Bearer ${ACCESS2}`);
  clock -= 2 * 3600e3;
});

test('network failure -> SyncError network; session kept; nothing leaked', async () => {
  const { c, storage } = signedInClient(() => { throw new TypeError(`Failed to fetch with ${ACCESS}`); });
  let e;
  const logs = await captureConsole(async () => { e = await c.upsert('entries', [{ id: 'x' }]).catch((x) => x); });
  assert.equal(e.code, 'network');
  assert.ok(storage.m.has(SESSION_KEY));
  assert.deepEqual(leaks(`${e.message} ${e.stack} ${JSON.stringify(e)} ${logs}`), []);
});

test('server error -> SyncError server with the status only (no response body echoed)', async () => {
  const { c } = signedInClient(() => json(500, { message: `boom ${ACCESS}` }));
  const e = await c.select('entries').catch((x) => x);
  assert.equal(e.code, 'server');
  assert.equal(e.status, 500);
  assert.deepEqual(leaks(e.message), []);
});

test('no session -> REST calls throw SyncError session without any request', async () => {
  const fetch = fakeFetch(() => json(200, []));
  const c = createSupabaseLite({ url: URL0, anonKey: KEY, fetch, storage: memStorage(), now });
  const e = await c.select('entries').catch((x) => x);
  assert.equal(e.code, 'session');
  assert.equal(fetch.calls.length, 0);
});

test('signOut: logout call with bearer, local session cleared even when the call fails', async () => {
  const { c, fetch, storage } = signedInClient(() => { throw new TypeError('offline'); });
  await c.signOut();
  assert.equal(fetch.calls[0].url, `${URL0}/auth/v1/logout?scope=local`, 'this device only, never every device');
  assert.equal(fetch.calls[0].method, 'POST');
  assert.equal(fetch.calls[0].headers.Authorization, `Bearer ${ACCESS}`);
  assert.equal(storage.m.has(SESSION_KEY), false);
  assert.equal(c.session(), null);
  await c.signOut(); // signed out already: no request, no throw
  assert.equal(fetch.calls.length, 1);
});

test('count: exact count of live rows from Content-Range', async () => {
  const { c, fetch } = signedInClient(() => json(200, [], { 'Content-Range': '0-0/57' }));
  assert.equal(await c.count('entries'), 57);
  const u = new URL(fetch.calls[0].url);
  assert.equal(u.searchParams.get('deleted_at'), 'is.null');
  assert.match(fetch.calls[0].headers.Prefer, /count=exact/);
  const { c: c2 } = signedInClient(() => json(200, [], { 'Content-Range': '*/0' }));
  assert.equal(await c2.count('entries'), 0);
});

test('corrupt stored session is treated as signed out', () => {
  const storage = memStorage();
  storage.setItem(SESSION_KEY, '{not json');
  const c = createSupabaseLite({ url: URL0, anonKey: KEY, fetch: fakeFetch(() => json(200, [])), storage, now });
  assert.equal(c.session(), null);
});

// ---------------------------------------------------------------- fix round 1 (security review)
test('refresh race: signOut during a pending refresh never resurrects the session; logout uses the fresh token', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const storage = memStorage();
  const { c, fetch } = signedInClient(async (call) => {
    if (call.url.includes('grant_type=refresh_token')) { await gate; return json(200, tokenBody(ACCESS2, REFRESH2)); }
    if (call.url.includes('/auth/v1/logout')) return new Response(null, { status: 204 });
    return json(200, []);
  }, storage);
  clock += 2 * 3600e3; // expired -> the next request refreshes first
  const pending = c.select('entries').catch((e) => e);
  await new Promise((r) => setTimeout(r, 0));
  const out = c.signOut();
  release();
  await out;
  const e = await pending;
  clock -= 2 * 3600e3;
  assert.equal(e.code, 'session');
  assert.equal(storage.m.has(SESSION_KEY), false, 'session stays cleared');
  assert.equal(c.session(), null);
  const logouts = fetch.calls.filter((x) => x.url.includes('/auth/v1/logout'));
  assert.ok(logouts.every((x) => x.url.endsWith('/auth/v1/logout?scope=local')));
  assert.deepEqual(logouts.map((x) => x.headers.Authorization).sort(), [`Bearer ${ACCESS}`, `Bearer ${ACCESS2}`].sort(),
    'the current token and the refreshed (orphan) token are each revoked');
});

test('refresh race: a new sign-in during a pending refresh keeps the new session', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const storage = memStorage();
  const { c } = signedInClient(async (call) => {
    if (call.url.includes('grant_type=refresh_token')) { await gate; return json(200, tokenBody(ACCESS2, REFRESH2)); }
    if (call.url.includes('grant_type=password')) return json(200, { ...tokenBody('access-NEW', 'refresh-NEW'), user: { id: 'user-2', email: 'b@example.test' } });
    return json(200, []);
  }, storage);
  clock += 2 * 3600e3;
  const pending = c.select('entries').catch((e) => e);
  await new Promise((r) => setTimeout(r, 0));
  await c.signIn('b@example.test', PASSWORD);
  release();
  const e = await pending;
  clock -= 2 * 3600e3;
  assert.equal(e.code, 'session');
  assert.equal(c.session().userId, 'user-2');
  assert.match(storage.m.get(SESSION_KEY), /refresh-NEW/);
});

test('session is bound to the backend origin: another origin never reuses it', async () => {
  const storage = memStorage();
  const a = createSupabaseLite({ url: URL0, anonKey: KEY, fetch: fakeFetch(() => json(200, tokenBody())), storage, now });
  await a.signIn('a@example.test', PASSWORD);
  assert.ok(a.session());
  assert.equal(a.origin, URL0);
  const f = fakeFetch(() => json(200, []));
  const local = createSupabaseLite({ url: 'http://127.0.0.1:54321', anonKey: 'test', fetch: f, storage, now });
  assert.equal(local.session(), null, 'localhost override must not see the real session');
  await assert.rejects(local.select('entries'), (e) => e.code === 'session');
  assert.equal(f.calls.length, 0, 'no token sent to the other origin');
  assert.ok(a.session(), 'the real session is untouched');
});

// ---------------------------------------------------------------- fix round 2
test('every request: redirect error and an abort signal', async () => {
  const { c, fetch } = signedInClient(() => json(200, []));
  await c.select('accounts');
  assert.equal(fetch.calls[0].redirect, 'error');
  assert.ok(fetch.calls[0].signal instanceof AbortSignal);
});

test('a hung request times out as a retryable network error, aborting the fetch; refresh single-flight settles', async () => {
  let aborted = 0;
  const hang = (call) => new Promise((_, reject) => { call.signal?.addEventListener('abort', () => { aborted++; reject(new DOMException('aborted', 'AbortError')); }); });
  const { c, storage } = signedInClient(hang, memStorage(), { timeoutMs: 20 });
  const e = await c.select('accounts').catch((x) => x);
  assert.equal(e.code, 'network');
  assert.equal(aborted, 1);
  assert.ok(storage.m.has(SESSION_KEY), 'session kept');
  // A fetch that ignores the signal entirely still times out.
  const { c: c2 } = signedInClient(() => new Promise(() => {}), memStorage(), { timeoutMs: 20 });
  assert.equal((await c2.upsert('entries', [{ id: 'x' }]).catch((x) => x)).code, 'network');
  // A hung refresh: the single-flight refresh settles (network), and the next call refreshes again.
  let n = 0;
  const { c: c3, fetch: f3 } = signedInClient((call) => {
    if (call.url.includes('grant_type=refresh_token')) return ++n === 1 ? new Promise(() => {}) : json(200, tokenBody(ACCESS2, REFRESH2));
    return json(200, []);
  }, memStorage(), { timeoutMs: 20 });
  clock += 2 * 3600e3;
  const [x, y] = await Promise.all([c3.select('accounts').catch((q) => q), c3.select('goals').catch((q) => q)]);
  assert.equal(x.code, 'network');
  assert.equal(y.code, 'network');
  assert.deepEqual(await c3.select('rules'), []);
  clock -= 2 * 3600e3;
  assert.equal(f3.calls.filter((q) => q.url.includes('refresh_token')).length, 2);
});

for (const [label, reply, code] of [
  ['429', () => json(429, { message: 'slow down' }), 'server'],
  ['503', () => json(503, {}), 'server'],
  ['network failure', () => { throw new TypeError('offline'); }, 'network'],
]) {
  test(`refresh failing with ${label} keeps the session (only an invalid grant ends it)`, async () => {
    const { c, storage } = signedInClient((call) => (call.url.includes('/auth/v1/token') ? reply() : json(401, {})));
    const e = await c.select('accounts').catch((x) => x);
    assert.equal(e.code, code);
    assert.ok(storage.m.has(SESSION_KEY));
    assert.ok(c.session());
  });
}

test('refresh 401 (invalid grant) ends the session', async () => {
  const { c, storage } = signedInClient((call) => (call.url.includes('/auth/v1/token') ? json(401, { error: 'invalid_grant' }) : json(401, {})));
  assert.equal((await c.select('accounts').catch((x) => x)).code, 'session');
  assert.equal(storage.m.has(SESSION_KEY), false);
});

test('another tab refreshed meanwhile: the newer stored session is adopted, nothing is ended or revoked', async () => {
  const storage = memStorage();
  let release;
  const gate = new Promise((r) => { release = r; });
  const { c, fetch } = signedInClient(async (call) => {
    if (call.url.includes('grant_type=refresh_token')) { await gate; return json(400, { error: 'invalid_grant' }); } // token already rotated
    return call.headers.Authorization === 'Bearer access-TAB2' ? json(200, [{ id: 'ok' }]) : json(401, {});
  }, storage);
  const pending = c.select('accounts');
  await new Promise((r) => setTimeout(r, 0));
  storage.setItem(SESSION_KEY, sessionJson('access-TAB2', 'refresh-TAB2')); // the other tab's refresh landed
  release();
  assert.deepEqual(await pending, [{ id: 'ok' }]);
  assert.match(storage.m.get(SESSION_KEY), /refresh-TAB2/);
  assert.equal(fetch.calls.filter((x) => x.url.includes('logout')).length, 0);
  // Same when our own refresh succeeds but the other tab's landed first: keep theirs, don't revoke ours.
  let release2;
  const gate2 = new Promise((r) => { release2 = r; });
  const s2 = memStorage();
  const { c: c2, fetch: f2 } = signedInClient(async (call) => {
    if (call.url.includes('grant_type=refresh_token')) { await gate2; return json(200, tokenBody(ACCESS2, REFRESH2)); }
    return call.headers.Authorization === 'Bearer access-TAB2' ? json(200, []) : json(401, {});
  }, s2);
  const p2 = c2.select('accounts');
  await new Promise((r) => setTimeout(r, 0));
  s2.setItem(SESSION_KEY, sessionJson('access-TAB2', 'refresh-TAB2'));
  release2();
  assert.deepEqual(await p2, []);
  assert.match(s2.m.get(SESSION_KEY), /refresh-TAB2/);
  assert.equal(f2.calls.filter((x) => x.url.includes('logout')).length, 0);
});

test('a refresh superseded by a new sign-in is revoked at once; a stale orphan is never used by a later sign-out', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const storage = memStorage();
  const { c, fetch } = signedInClient(async (call) => {
    if (call.url.includes('grant_type=refresh_token')) { await gate; return json(200, tokenBody(ACCESS2, REFRESH2)); }
    if (call.url.includes('grant_type=password')) return json(200, tokenBody('access-NEW', 'refresh-NEW'));
    if (call.url.includes('logout')) return new Response(null, { status: 204 });
    return json(200, []);
  }, storage);
  clock += 2 * 3600e3;
  const pending = c.select('entries').catch((e) => e);
  await new Promise((r) => setTimeout(r, 0));
  await c.signIn('a@example.test', PASSWORD);
  release();
  await pending;
  clock -= 2 * 3600e3;
  await new Promise((r) => setTimeout(r, 0));
  const revoked = fetch.calls.filter((x) => x.url.includes('logout')).map((x) => x.headers.Authorization);
  assert.deepEqual(revoked, [`Bearer ${ACCESS2}`], 'the superseded refresh result was revoked');
  fetch.calls.length = 0;
  await c.signOut();
  assert.deepEqual(fetch.calls.filter((x) => x.url.includes('logout')).map((x) => x.headers.Authorization), ['Bearer access-NEW'], 'only the current session');
});

// ---------------------------------------------------------------- fix round 3
const otherUser = (access = 'access-USER2', refresh = 'refresh-USER2') => JSON.stringify({ origin: URL0, access_token: access, refresh_token: refresh, expires_at: clock + 3600e3, user: { id: 'user-2', email: 'b@example.test' } });

test('refresh race: another tab stored a DIFFERENT user\'s session -> not adopted; our new token revoked; theirs kept', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const storage = memStorage();
  const { c, fetch } = signedInClient(async (call) => {
    if (call.url.includes('grant_type=refresh_token')) { await gate; return json(200, tokenBody(ACCESS2, REFRESH2)); }
    if (call.url.includes('logout')) return new Response(null, { status: 204 });
    return json(401, {});
  }, storage);
  const pending = c.select('accounts', { uid: 'user-1' }).catch((e) => e);
  await new Promise((r) => setTimeout(r, 0));
  storage.setItem(SESSION_KEY, otherUser());
  release();
  const e = await pending;
  assert.equal(e.code, 'session');
  assert.match(storage.m.get(SESSION_KEY), /refresh-USER2/, 'the other user\'s session is untouched');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(fetch.calls.filter((x) => x.url.includes('logout')).map((x) => x.headers.Authorization), [`Bearer ${ACCESS2}`]);
  assert.ok(!fetch.calls.some((x) => x.headers.Authorization === 'Bearer access-USER2'), 'never sent their token');
});

test('data calls carry the expected user: a session that changed user fails with stale, no request sent', async () => {
  const storage = memStorage();
  const { c, fetch } = signedInClient(() => json(200, []), storage);
  storage.setItem(SESSION_KEY, otherUser());
  for (const call of [() => c.select('accounts', { uid: 'user-1' }), () => c.upsert('accounts', [{ id: 'x' }], { uid: 'user-1' }), () => c.selectIds('accounts', ['x'], { uid: 'user-1' }), () => c.count('accounts', { uid: 'user-1' })]) {
    assert.equal((await call().catch((e) => e)).code, 'stale');
  }
  assert.equal(fetch.calls.length, 0);
  assert.deepEqual(await c.select('accounts', { uid: 'user-2' }), [], 'the matching user works');
});

test('signOut({onlyUser}) leaves another user\'s stored session alone (no clear, no logout call)', async () => {
  const storage = memStorage();
  const { c, fetch } = signedInClient(() => new Response(null, { status: 204 }), storage);
  storage.setItem(SESSION_KEY, otherUser());
  await c.signOut({ onlyUser: 'user-1' });
  assert.match(storage.m.get(SESSION_KEY), /refresh-USER2/);
  assert.equal(fetch.calls.length, 0);
  await c.signOut({ onlyUser: 'user-2' });
  assert.equal(storage.m.has(SESSION_KEY), false);
  assert.equal(fetch.calls.length, 1);
});

test('a different user\'s expired session is not even refreshed for a call expecting another user', async () => {
  const storage = memStorage();
  const { c, fetch } = signedInClient(() => json(200, tokenBody(ACCESS2, REFRESH2)), storage);
  storage.setItem(SESSION_KEY, JSON.stringify({ origin: URL0, access_token: 'a2', refresh_token: 'r2', expires_at: clock - 1, user: { id: 'user-2', email: 'b@example.test' } }));
  assert.equal((await c.select('accounts', { uid: 'user-1' }).catch((e) => e)).code, 'stale');
  assert.equal(fetch.calls.length, 0, 'no refresh with their token');
});

// ---------------------------------------------------------------- fix round 4
test('signOut waiting on a refresh never clears a session another tab stored meanwhile', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const storage = memStorage();
  const { c } = signedInClient(async (call) => {
    if (call.url.includes('grant_type=refresh_token')) { await gate; return json(200, tokenBody(ACCESS2, REFRESH2)); }
    if (call.url.includes('logout')) return new Response(null, { status: 204 });
    return json(401, {});
  }, storage);
  const pending = c.select('accounts').catch((e) => e);
  await new Promise((r) => setTimeout(r, 0));
  const out = c.signOut();
  await new Promise((r) => setTimeout(r, 0));
  storage.setItem(SESSION_KEY, otherUser()); // another tab signs in while our sign-out waits
  release();
  await out;
  await pending;
  assert.match(storage.m.get(SESSION_KEY) ?? '', /refresh-USER2/, 'their session survives our sign-out');
});

test('a table missing on the server (schema.sql not re-run): SyncError code "schema", never the server text', async () => {
  const replies = [
    () => json(404, { code: 'PGRST205', message: "Could not find the table 'public.habits' in the schema cache" }),
    () => json(404, { code: '42P01', message: 'relation "public.habit_logs" does not exist' }),
    () => json(404, null),
  ];
  for (const [i, reply] of replies.entries()) {
    const { c } = signedInClient(reply);
    await assert.rejects(c.select(i === 1 ? 'habit_logs' : 'habits'), (e) => e instanceof SyncError && e.code === 'schema' && !/public\./.test(e.message));
  }
  const { c } = signedInClient(() => json(400, { code: '42P01', message: 'relation "public.habits" does not exist' }));
  await assert.rejects(c.select('habits'), (e) => e.code === 'schema');
  const other = signedInClient(() => json(500, { message: 'boom' }));
  await assert.rejects(other.c.select('habits'), (e) => e.code === 'server');
});
