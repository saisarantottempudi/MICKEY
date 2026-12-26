// calendar_feeds over REST (js/supabase-lite.js, client.feed): exact requests and how failures map.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseLite, SESSION_KEY } from '../js/supabase-lite.js';
import { memStorage } from './sync-helpers.js';

const URL0 = 'https://abcdefgh.supabase.co';
const UID = 'user-1';
const HASH = 'a'.repeat(64);
const AT = '2026-05-20T10:00:00.000Z';
const ROW = { include_notes: false, created_at: AT };
const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });

function client(reply) {
  const storage = memStorage();
  storage.setItem(SESSION_KEY, JSON.stringify({ origin: URL0, access_token: 'fake-access', refresh_token: 'fake-refresh', expires_at: Date.parse(AT) + 3600e3, user: { id: UID, email: 'a@example.test' } }));
  const calls = [];
  const fetch = async (url, init) => { const u = new URL(url); calls.push({ method: init.method, path: u.pathname, q: Object.fromEntries(u.searchParams), prefer: init.headers.Prefer, body: init.body && JSON.parse(init.body) }); return reply(calls.length); };
  return { c: createSupabaseLite({ url: URL0, anonKey: 'k', fetch, storage, now: () => Date.parse(AT) }), calls, storage };
}

test('feed requests: own row only, plain insert to create, merge to replace', async () => {
  const { c, calls } = client(() => json(200, [ROW]));
  const opts = { uid: UID };
  assert.deepEqual(await c.feed.get(opts), ROW);
  await c.feed.insert({ token_hash: HASH, include_notes: true }, opts);
  await c.feed.replace({ token_hash: HASH }, opts);
  await c.feed.patch({ include_notes: true }, opts);
  await c.feed.remove(opts);
  const select = 'include_notes,created_at';
  const mine = `eq.${UID}`;
  const path = '/rest/v1/calendar_feeds';
  assert.deepEqual(calls, [
    { method: 'GET', path, q: { select, user_id: mine }, prefer: undefined, body: undefined },
    { method: 'POST', path, q: { select }, prefer: 'return=representation', body: { token_hash: HASH, include_notes: true, user_id: UID } },
    { method: 'POST', path, q: { select, on_conflict: 'user_id' }, prefer: 'resolution=merge-duplicates,return=representation', body: { token_hash: HASH, user_id: UID } },
    { method: 'PATCH', path, q: { select, user_id: mine }, prefer: 'return=representation', body: { include_notes: true } },
    { method: 'DELETE', path, q: { user_id: mine }, prefer: 'return=minimal', body: undefined },
  ]);
});

test('feed failures: missing table, conflict, expired session, another user, odd replies', async () => {
  const fails = async (reply, code, status, uid = UID) => {
    const { c, calls, storage } = client(reply);
    await assert.rejects(c.feed.insert({ token_hash: HASH }, { uid }), (e) => {
      assert.deepEqual([e.code, e.status], [code, status]);
      assert.ok(!e.message.includes(HASH));
      return true;
    });
    return { calls, storage };
  };
  await fails(() => json(404, { code: 'PGRST205' }), 'schema', 404);
  await fails(() => json(409, { code: '23505' }), 'server', 409);
  await fails(() => json(500, {}), 'server', 500);
  await fails(() => { throw new TypeError('offline'); }, 'network', undefined);
  await fails(() => json(200, { nope: 1 }), 'server', undefined);
  assert.equal((await fails((n) => json(n === 2 ? 400 : 401, {}), 'session', 400)).storage.m.size, 0);
  assert.equal((await fails(() => json(200, [ROW]), 'stale', undefined, 'someone-else')).calls.length, 0, 'nothing is sent for another user');
  assert.equal(await client(() => json(200, [])).c.feed.get({ uid: UID }), null);
});
