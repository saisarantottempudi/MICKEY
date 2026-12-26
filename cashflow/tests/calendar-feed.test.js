// The private calendar link: token, addresses, and the client against the local fake server
// (scripts/fake-supabase.mjs), which runs the generated calendar function.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newStore, memStorage, fakeEnv, settle } from './sync-helpers.js';
import { newFeedToken, hashToken, feedUrl, webcalUrl, feedMessage, createFeedLink } from '../js/calendar-feed.js';
import { createSupabaseLite, SyncError, TABLES } from '../js/supabase-lite.js';
import { createSync, SYNC_TABLES } from '../js/sync.js';
import { DEFAULT_COLUMNS } from '../js/todos.js';
import { parseIcs, prop, textOf } from './ics-helpers.js';

const PROJECT = 'https://abcdefgh.supabase.co';
const TOKEN = 'a_-Z'.repeat(10) + 'abc';

test('tokens: 32 random bytes as 43 base64url characters, never the same', () => {
  const all = Array.from({ length: 500 }, () => newFeedToken());
  for (const t of all) assert.match(t, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(new Set(all).size, 500);
  const asked = [];
  const token = newFeedToken({ getRandomValues: (a) => { asked.push([a.constructor.name, a.length]); return a.fill(251); } });
  assert.deepEqual(asked, [['Uint8Array', 32]], 'from the browser’s secure generator');
  assert.deepEqual([...Buffer.from(token, 'base64url')], Array(32).fill(251), 'no bits are lost');
});

test('hashToken: SHA-256 as 64 hex characters, the same every time', async () => {
  assert.equal(await hashToken(TOKEN), createHash('sha256').update(TOKEN).digest('hex'));
  assert.equal(await hashToken(TOKEN), await hashToken(TOKEN));
  assert.match(await hashToken(newFeedToken()), /^[0-9a-f]{64}$/);
  assert.notEqual(await hashToken(newFeedToken()), await hashToken(newFeedToken()));
});

test('addresses: the project’s function with the token in the query, https and webcal', () => {
  const url = `${PROJECT}/functions/v1/calendar-feed?t=${TOKEN}`;
  assert.equal(feedUrl(PROJECT, TOKEN), url);
  assert.equal(feedUrl(`${PROJECT}/`, TOKEN), url);
  assert.equal(webcalUrl(url), url.replace('https:', 'webcal:'));
  assert.equal(feedUrl('http://127.0.0.1:54321', TOKEN), `http://127.0.0.1:54321/functions/v1/calendar-feed?t=${TOKEN}`, 'the local fake server');
  for (const bad of ['http://abcdefgh.supabase.co', 'https://example.com', 'https://abcdefgh.supabase.co.example.com', `${PROJECT}/x`, `${PROJECT}?a=1`, 'javascript:alert(1)', '', null]) {
    assert.throws(() => feedUrl(bad, TOKEN), (e) => e instanceof TypeError && !e.message.includes(TOKEN), String(bad));
  }
  for (const bad of ['', 'short', `${TOKEN}&x=1`, null]) assert.throws(() => feedUrl(PROJECT, bad), TypeError);
  assert.throws(() => webcalUrl('javascript:alert(1)'), TypeError);
});

test('every problem has its own words, and none repeats what the server said', () => {
  const say = (code, status) => feedMessage(new SyncError(code, 'raw server text', status));
  assert.match(say('schema', 404), /supabase\/schema\.sql again/);
  assert.match(say('network'), /reach/);
  assert.match(say('session', 401), /Sign in again/);
  assert.match(say('server', 409), /already.*Regenerate/s);
  assert.match(say('stale'), /signed in or out/i);
  assert.match(say('server', 500), /Try again/);
  assert.match(feedMessage(new Error('raw server text')), /Try again/);
  for (const c of ['schema', 'network', 'session', 'server', 'stale', 'x']) assert.doesNotMatch(say(c), /raw server text/);
});

test('create sends the notes choice in so many words, and off unless it is exactly true', async () => {
  const sent = [];
  const client = { session: () => ({ userId: 'u' }), feed: { insert: async (row) => { sent.push(row); return { include_notes: row.include_notes, created_at: row.created_at }; } } };
  const link = createFeedLink({ client, sync: { signedIn: () => true }, url: PROJECT });
  for (const o of [undefined, {}, { includeNotes: false }, { includeNotes: 'yes' }, { includeNotes: true }]) await link.create(o);
  assert.ok(sent.every((row) => Object.hasOwn(row, 'include_notes')), 'never left to the table’s default');
  assert.deepEqual(sent.map((row) => row.include_notes), [false, false, false, false, true]);
});

// ---------------------------------------------------------------- against the fake server
let server; let base;
before(async () => {
  const port = 40000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [fileURLToPath(new URL('../scripts/fake-supabase.mjs', import.meta.url))], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.log = '';
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => { server.log += d; if (server.log.includes('fake supabase on')) resolve(); });
    server.on('exit', (code) => reject(new Error(`exited ${code}`)));
  });
});
after(() => server.kill());

const USERS = { tester: ['tester@example.test', 'fake-pass-123'], other: ['other@example.test', 'fake-pass-456'] };
async function device(who = 'tester') {
  const store = await newStore();
  const storage = memStorage();
  const client = createSupabaseLite({ url: base, anonKey: 'test', storage });
  const env = fakeEnv();
  const sync = createSync(client, store, { storage, locks: null, isOnline: () => true, win: env.win, doc: env.doc, setTimeout: env.setTimeout, clearTimeout: env.clearTimeout, setInterval: env.setInterval, clearInterval: env.clearInterval });
  const feed = createFeedLink({ client, sync, url: base });
  if (who) { const r = await sync.signIn(...USERS[who]); if (r.needsConfirm) await sync.confirmMerge(); }
  return { store, storage, client, sync, feed };
}
const events = async (url) => { const r = await fetch(url); return r.status === 200 ? parseIcs(await r.text()).kids : r.status; };

test('create, read, notes, regenerate, revoke: the address works exactly as long as it should', async () => {
  const { store, storage, sync, feed } = await device();
  const s = await store.addSpace({ name: 'Garden' });
  const b = await store.addBoard({ spaceId: s.id, name: 'Plan', columns: DEFAULT_COLUMNS() });
  await store.addTask({ boardId: b.id, columnId: 'todo', title: 'Dig, plant; water', notes: 'private note', due: '2099-05-20' });
  await store.addTask({ boardId: b.id, columnId: 'todo', title: 'No date' });
  await sync.syncNow();

  assert.equal(await feed.status(), null);
  const { url, row: made } = await feed.create();
  const token = new URL(url).searchParams.get('t');
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const row = await feed.status();
  assert.deepEqual(made, row, 'the row as the server saved it; notes are off unless asked for');
  assert.deepEqual([Object.keys(row).sort(), row.includeNotes], [['createdAt', 'includeNotes'], false], 'the hash is not even read back');
  assert.ok(Math.abs(Date.now() - Date.parse(row.createdAt)) < 60000);

  let list = await events(url);
  assert.deepEqual(list.map((e) => textOf(e, 'SUMMARY')), ['Dig, plant; water']);
  assert.ok(!textOf(list[0], 'DESCRIPTION').includes('private note'));
  assert.equal((await feed.setNotes(true)).includeNotes, true);
  assert.ok(textOf((await events(url))[0], 'DESCRIPTION').includes('private note'), 'the same address');

  await assert.rejects(feed.create({ includeNotes: false }), (e) => e.status === 409);
  assert.equal((await events(url)).length, 1, 'a second create never replaces a link silently');
  const { url: next, row: kept } = await feed.regenerate();
  assert.equal(kept.includeNotes, true, 'what the server kept, not what this device remembers');
  assert.notEqual(next, url);
  assert.equal(await events(url), 404);
  assert.equal((await events(next)).length, 1);
  assert.equal((await feed.status()).includeNotes, true, 'the notes choice is kept');

  // The token is nowhere on the device: not in storage, records, the outbox or a backup.
  const secret = new URL(next).searchParams.get('t');
  const everything = JSON.stringify([[...storage.m], store.state, await store.outbox(), await store.exportJson()]);
  for (const x of [token, secret, await hashToken(secret), 'calendar_feeds', 'calendar-feed']) assert.ok(!everything.includes(x), x.slice(0, 14));
  assert.ok(![...SYNC_TABLES, ...TABLES].includes('calendar_feeds'));

  await feed.revoke();
  assert.equal(await feed.status(), null);
  assert.equal(await events(next), 404);
  await feed.revoke(); // already gone: fine
  assert.equal(await feed.setNotes(true), null, 'no link to change');
  assert.equal(prop({ props: [] }, 'x'), undefined);
  await settle();
  for (const x of [token, secret]) assert.ok(!server.log.includes(x), 'nor in the server’s log');
});

test('the token reaches no browser storage and no console, whatever happens', async () => {
  const { feed, client } = await device();
  const seen = [];
  const undo = [];
  const swap = (obj, key, value) => { const old = Object.getOwnPropertyDescriptor(obj, key); Object.defineProperty(obj, key, { value, configurable: true, writable: true }); undo.push(() => (old ? Object.defineProperty(obj, key, old) : delete obj[key])); };
  const spy = (name) => new Proxy({}, { get: (_, k) => (...a) => { seen.push([name, String(k), ...a.map((x) => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x)))].join(' ')); return null; } });
  for (const name of ['localStorage', 'sessionStorage']) swap(globalThis, name, spy(name));
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) swap(console, k, spy('console')[k]);
  const urls = [];
  try {
    localStorage.setItem('check', 'the spy works'); console.warn('check');
    urls.push((await feed.create()).url, (await feed.regenerate()).url);
    await feed.create().catch(() => {}); // refused: there is one
    const { replace } = client.feed;
    client.feed.replace = async () => { throw new Error('lost'); };
    await feed.regenerate().catch(() => {});
    client.feed.replace = replace;
    await feed.revoke();
  } finally { undo.forEach((f) => f()); }
  assert.equal(seen.length, 2, seen.map((x) => x.slice(0, 40)).join('\n'));
  for (const url of urls) assert.ok(!seen.join('\n').includes(new URL(url).searchParams.get('t')));
});

test('each account has its own link and sees only its own tasks', async () => {
  const a = await device('tester');
  const b = await device('other');
  const { url: urlA } = await a.feed.create({ includeNotes: false });
  assert.equal(await b.feed.status(), null);
  const { url: urlB } = await b.feed.create({ includeNotes: true });
  assert.deepEqual(await events(urlB), []);
  await b.feed.revoke();
  assert.ok(Array.isArray(await events(urlA)), 'the other account’s link is untouched');
  await a.feed.revoke();
});

test('signed out, or waiting for the merge answer: no user, and nothing is sent', async () => {
  const d = await device(null);
  assert.equal(d.feed.userId(), null);
  for (const call of [() => d.feed.status(), () => d.feed.create({}), () => d.feed.regenerate(), () => d.feed.setNotes(true), () => d.feed.revoke()]) await assert.rejects(call(), (e) => e.code === 'session');
  const pending = createFeedLink({ client: { session: () => ({ userId: 'u' }), feed: {} }, sync: { signedIn: () => false }, url: base });
  assert.equal(pending.userId(), null);
});
