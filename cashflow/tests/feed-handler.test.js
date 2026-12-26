// The calendar function: its handler with fake data, then the generated single file (index.ts) run as
// Deno would run it, against a fake of the project's REST API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { handle } from '../supabase/functions/calendar-feed/handler.js';
import { buildFunction } from '../scripts/build-function.mjs';
import { loadFunction, fakeRest } from '../scripts/fake-function.mjs';
import { createFakeBackend } from '../scripts/fake-backend.mjs';
import { DEFAULT_COLUMNS } from '../js/todos.js';
import { parseIcs, prop, textOf } from './ics-helpers.js';

const NOW = '2026-05-20T10:15:30.000Z';
const BASE = 'https://abcdefgh.supabase.co/functions/v1/calendar-feed';
const TOKEN = 'A'.repeat(42) + 'E';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const row = (data, over = {}) => ({ id: data.id, data, deleted_at: null, ...over });
const space = { id: 's1', name: 'Garden' };
const board = { id: 'b1', spaceId: 's1', name: 'Plan', columns: DEFAULT_COLUMNS(), labels: [] };
const task = (id, over = {}) => ({ id, boardId: 'b1', columnId: 'todo', title: `Task ${id}`, notes: 'private note', priority: 'none', due: '2026-05-21', updatedAt: NOW, ...over });
const DATA = { spaces: [row(space)], boards: [row(board)], tasks: [row(task('t1'))] };

function setup({ feed = { user_id: 'u1', token_hash: sha(TOKEN), include_notes: false }, data = DATA } = {}) {
  const calls = { lookup: [], load: [] };
  const deps = {
    lookupFeed: async (hash) => { calls.lookup.push(hash); return feed && feed.token_hash === hash ? feed : null; },
    loadTasks: async (uid) => { calls.load.push(uid); return data; },
    now: () => NOW,
  };
  return { calls, deps, get: (query = `?t=${TOKEN}`, init) => handle(new Request(`${BASE}${query}`, init), deps) };
}
/** Everything a caller can see. */
const seen = async (res) => ({ status: res.status, headers: [...res.headers].sort(), body: await res.text() });
const uids = (text) => parseIcs(text).kids.map((e) => prop(e, 'UID').split('@')[0]);

test('a good link: 200, the calendar, and headers that keep it private', async () => {
  const { get, calls } = setup();
  const res = await get();
  assert.equal(res.status, 200);
  assert.deepEqual(Object.fromEntries(res.headers), {
    'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, max-age=300',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  });
  assert.deepEqual(uids(await res.text()), ['t1']);
  assert.deepEqual(calls, { lookup: [sha(TOKEN)], load: ['u1'] }, 'looked up by hash only; only that user’s tasks are read');
});

test('unknown, empty, missing, malformed, repeated and revoked links get the same 404, byte for byte', async () => {
  const { get, calls } = setup();
  const revoked = setup({ feed: null });
  const want = await seen(await get(`?t=${'B'.repeat(43)}`));
  assert.equal(want.status, 404);
  for (const q of ['', '?', '?t=', '?t', '?t=short', `?t=${TOKEN}x`, `?t=${TOKEN.slice(1)}`, `?t=${'a'.repeat(6000)}`, '?t=%00%ff', '?t=../../x', `?token=${TOKEN}`, `?T=${TOKEN}`, `?t=${TOKEN}&t=${TOKEN}`]) {
    assert.deepEqual(await seen(await get(q)), want, q.slice(0, 40));
  }
  assert.deepEqual(await seen(await revoked.get()), want, 'revoked');
  assert.equal(calls.lookup.length, 14, 'each one is hashed and looked up alike, whatever its length');
  assert.ok(calls.lookup.every((x) => /^[0-9a-f]{64}$/.test(x)));
  assert.deepEqual([...calls.load, ...revoked.calls.load], []);
});

test('the token is read from the query only, and a row that is not for this hash is refused', async () => {
  const { deps } = setup();
  assert.equal((await handle(new Request(`${BASE}/${TOKEN}`), deps)).status, 404);
  assert.equal((await handle(new Request(BASE, { headers: { authorization: `Bearer ${TOKEN}` } }), deps)).status, 404);
  for (const token_hash of [sha('other'), sha(TOKEN).slice(0, 63), '', null, undefined]) {
    const res = await handle(new Request(`${BASE}?t=${TOKEN}`), { ...deps, lookupFeed: async () => ({ user_id: 'u1', token_hash, include_notes: true }) });
    assert.equal(res.status, 404, String(token_hash));
  }
  const odd = await handle(new Request(`${BASE}?t=`), { ...deps, lookupFeed: async (hash) => ({ user_id: 'u1', token_hash: hash }) });
  assert.equal(odd.status, 404, 'a stored hash of something that is not a token opens nothing');
});

test('HEAD answers like GET without a body; other methods are refused before anything is read', async () => {
  const { get, calls } = setup();
  const [g, hd] = [await seen(await get()), await seen(await get(undefined, { method: 'HEAD' }))];
  assert.deepEqual([hd.status, hd.headers, hd.body], [200, g.headers, '']);
  assert.equal((await get('?t=no', { method: 'HEAD' })).status, 404);
  const before = calls.lookup.length;
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const res = await get(undefined, { method });
    assert.deepEqual([res.status, res.headers.get('allow')], [405, 'GET, HEAD'], method);
    assert.ok(!(await res.text()).includes(TOKEN));
  }
  assert.equal((await get(undefined, { method: 'OPTIONS' })).headers.get('access-control-allow-origin'), null, 'web pages can’t read a feed');
  assert.equal(calls.lookup.length, before);
});

test('nothing to show is still a valid calendar', async () => {
  for (const data of [{ spaces: [], boards: [], tasks: [] }, { ...DATA, tasks: [row(task('t', { due: undefined }))] }]) {
    const res = await setup({ data }).get();
    assert.equal(res.status, 200);
    assert.deepEqual(parseIcs(await res.text()).kids, []);
  }
});

test('notes travel only when the link says so', async () => {
  for (const [include_notes, want] of [[true, true], [false, false], [undefined, false], ['true', false]]) {
    const text = await (await setup({ feed: { user_id: 'u1', token_hash: sha(TOKEN), include_notes } }).get()).text();
    assert.equal(textOf(parseIcs(text).kids[0], 'DESCRIPTION').includes('private note'), want, String(include_notes));
  }
});

test('deleted and unusable records stay out, wherever the delete is recorded', async () => {
  const data = {
    spaces: [row(space), row({ ...space, id: 's2' }, { deleted_at: NOW })],
    boards: [row(board), row({ ...board, id: 'b2' }, { deleted_at: NOW }), row({ ...board, id: 'b3', deletedAt: NOW }), row({ ...board, id: 'b4', spaceId: 's2' })],
    tasks: [row(task('keep')), row(task('gone'), { deleted_at: NOW }), row(task('gone2', { deletedAt: NOW })), row(task('in-b2', { boardId: 'b2' })), row(task('in-b3', { boardId: 'b3' })), row(task('in-b4', { boardId: 'b4' })), { id: 'x', data: null, deleted_at: null }],
  };
  assert.deepEqual(uids(await (await setup({ data }).get()).text()), ['keep']);
});

test('raw rows: the column decides what is done, and done tasks leave after 7 days', async () => {
  const data = { ...DATA, tasks: [
    row(task('open', { doneAt: '2026-01-01T00:00:00.000Z' })), row(task('recent', { columnId: 'done', doneAt: '2026-05-18T00:00:00.000Z' })),
    row(task('old', { columnId: 'done', doneAt: '2026-05-01T00:00:00.000Z' }))] };
  const kids = parseIcs(await (await setup({ data }).get()).text()).kids;
  assert.deepEqual(kids.map((e) => prop(e, 'SUMMARY')), ['Task open', '✓ Task recent']);
});

test('a huge list is cut to 2000 events and about 2 MB, the newest dates kept', async () => {
  const day = (i) => new Date(Date.UTC(2010, 0, 1 + i)).toISOString().slice(0, 10);
  const many = Array.from({ length: 2105 }, (_, i) => row(task(`n${i}`, { due: day(i) })));
  const ids = uids(await (await setup({ data: { ...DATA, tasks: many } }).get()).text());
  assert.deepEqual([ids.length, ids[0], ids.at(-1)], [2000, 'n105', 'n2104']);
  const heavy = many.map((r) => row({ ...r.data, notes: '€'.repeat(2000) }));
  const text = await (await setup({ feed: { user_id: 'u1', token_hash: sha(TOKEN), include_notes: true }, data: { ...DATA, tasks: heavy } }).get()).text();
  assert.ok(Buffer.byteLength(text) <= 2_000_000 && Buffer.byteLength(text) > 1_900_000, String(Buffer.byteLength(text)));
  assert.equal(uids(text).at(-1), 'n2104');
});

test('any failure is the same plain 500: no message, stack or token, in the reply or the log', async () => {
  const logged = [];
  const real = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const { deps } = setup();
    const boom = () => { throw new Error(`secret detail ${TOKEN}`); };
    const all = [];
    for (const over of [{ lookupFeed: boom }, { loadTasks: boom }, { now: boom }, { now: () => 'never' }, { loadTasks: async () => null }, { loadTasks: async () => ({ tasks: 5 }) }]) {
      all.push(await seen(await handle(new Request(`${BASE}?t=${TOKEN}`), { ...deps, ...over })));
    }
    assert.equal(all[0].status, 500);
    assert.equal(all[0].body, 'Something went wrong.\n');
    for (const one of all) assert.deepEqual(one, all[0]);
    assert.ok(!JSON.stringify([all, logged]).match(/secret detail|AAAA|handler\.js/));
  } finally { console.error = real; }
});

// ---------------------------------------------------------------- the generated file
const INDEX = readFileSync(new URL('../supabase/functions/calendar-feed/index.ts', import.meta.url), 'utf8');

test('index.ts is up to date, stands alone and holds no key', () => {
  assert.ok(INDEX === buildFunction(), 'run node scripts/build-function.mjs');
  assert.doesNotMatch(INDEX, /^\s*(import|export)\b|\bimport\s*\(|\brequire\s*\(/m);
  assert.match(INDEX, /Deno\.serve\(/);
  assert.match(INDEX, /do not edit/i);
  assert.doesNotMatch(INDEX, new RegExp(`eyJ[A-Za-z0-9_-]{5,}|${'sb_' + 'secret_'}|https://[a-z0-9]+\\.supabase`));
  assert.deepEqual([...INDEX.matchAll(/Deno\.env\.get\('(\w+)'\)/g)].map((m) => m[1]).sort(), ['FEED_SERVICE_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL']);
});

function bundle({ env = {}, wrap = (f) => f, maxRows } = {}) {
  const backend = createFakeBackend();
  const [mine, other] = [backend.addUser('a@example.test', 'x'), backend.addUser('b@example.test', 'x')];
  const KEY = 'placeholder-service-key';
  const requests = [];
  const rest = fakeRest(backend, KEY, { maxRows });
  const run = loadFunction(INDEX, {
    env: { SUPABASE_URL: 'https://abcdefgh.supabase.co', SUPABASE_SERVICE_ROLE_KEY: KEY, ...env },
    fetch: wrap(async (url, init) => { requests.push({ url: String(url), init }); return rest(url, init); }),
  });
  const put = (uid, t, recs) => backend.upsert(uid, t, recs.map((data) => ({ id: data.id, data, updated_at: NOW })));
  for (const [uid, who] of [[mine, 'mine'], [other, 'theirs']]) { put(uid, 'spaces', [space]); put(uid, 'boards', [board]); put(uid, 'tasks', [task(who, { due: '2099-01-01' })]); }
  backend.feeds.put(mine, { token_hash: sha(TOKEN) });
  return { backend, mine, other, put, requests, get: (q = `?t=${TOKEN}`) => run(new Request(`${BASE}${q}`)) };
}

test('index.ts end to end: only the link owner’s tasks; revoking or replacing it is a 404', async () => {
  const b = bundle();
  assert.deepEqual(uids(await (await b.get()).text()), ['mine']);
  assert.ok(b.requests.every((r) => !r.url.includes(TOKEN) && !JSON.stringify(r.init ?? {}).includes(TOKEN)), 'the token itself goes nowhere');
  assert.ok(b.requests.every((r) => (r.init?.method ?? 'GET') === 'GET' && r.init.redirect === 'error'), 'reads only');
  b.backend.feeds.put(b.mine, { token_hash: sha('replaced') }, { merge: true });
  const replaced = await seen(await b.get());
  b.backend.feeds.delete(b.mine);
  assert.equal(replaced.status, 404);
  assert.deepEqual(await seen(await b.get()), replaced);
});

test('index.ts reads every page of a long list', async () => {
  const b = bundle();
  b.put(b.mine, 'tasks', Array.from({ length: 1500 }, (_, i) => task(`p-${i}`, { due: '2099-02-01' })));
  assert.equal(uids(await (await b.get()).text()).length, 1501);
});

test('index.ts: a project that sends fewer rows than asked for still gives the whole list', async () => {
  const b = bundle({ maxRows: 100 });
  b.put(b.mine, 'tasks', Array.from({ length: 250 }, (_, i) => task(`p-${i}`, { due: '2099-02-01' })));
  assert.equal(uids(await (await b.get()).text()).length, 251);
});

test('index.ts: a database that repeats the same page forever is given up on', async () => {
  const real = console.error;
  const logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    let n = 0;
    const b = bundle({ wrap: (rest) => async (url, init) => {
      if (!String(url).includes('/tasks?')) return rest(url, init);
      if (++n > 5000) return new Response('[]');
      return new Response(JSON.stringify([{ id: 'same', data: {}, deleted_at: null }]));
    } });
    assert.equal((await b.get()).status, 500);
    assert.ok(n <= 500, String(n));
    assert.match(logged.join('\n'), /too many pages of tasks/);
  } finally { console.error = real; }
});

test('index.ts: FEED_SERVICE_KEY is used when the usual key is absent or refused, and only then', async () => {
  const KEY = 'placeholder-service-key';
  for (const usual of [undefined, '', 'refused-key']) {
    const res = await bundle({ env: { SUPABASE_SERVICE_ROLE_KEY: usual, FEED_SERVICE_KEY: KEY } }).get();
    assert.equal(res.status, 200, String(usual));
    assert.deepEqual(uids(await res.text()), ['mine']);
  }
  const b = bundle({ env: { FEED_SERVICE_KEY: 'spare-key' } });
  assert.equal((await b.get()).status, 200);
  assert.ok(b.requests.every((r) => r.init.headers.apikey === KEY), 'the spare one stays unused');
});

test('index.ts: a missing key or a failing database is the plain 500, and logs say only which step', async () => {
  const logged = [];
  const real = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const cases = [bundle({ env: { SUPABASE_SERVICE_ROLE_KEY: undefined } }), bundle({ env: { SUPABASE_SERVICE_ROLE_KEY: 'wrong' } }),
      bundle({ wrap: () => async () => { throw new TypeError(`could not fetch ${TOKEN}`); } }), bundle({ wrap: () => async () => new Response('<html>', { status: 200 }) })];
    for (const c of cases) {
      const res = await c.get();
      assert.deepEqual([res.status, await res.text()], [500, 'Something went wrong.\n']);
    }
    assert.equal(logged.length, 4);
    assert.match(logged[0], /neither SUPABASE_SERVICE_ROLE_KEY nor FEED_SERVICE_KEY is set/);
    assert.match(logged[1], /calendar_feeds.*401/);
    assert.ok(!logged.join('\n').match(/AAAA|placeholder-service-key|wrong|[0-9a-f]{64}/), logged.join('\n'));
  } finally { console.error = real; }
});
