// Shipping rules for sync: the service worker never caches sync traffic, supabase/ and the fake server
// are repo-only, and schema.sql keeps every table locked to its owner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { computePrecache } from '../scripts/gen-precache.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const TABLES = ['accounts', 'entries', 'rules', 'goals', 'settings', 'habits', 'habit_logs', 'spaces', 'boards', 'tasks'];

/** Load sw.js in a sandbox with fake self/caches/fetch; returns a dispatcher for fetch events. */
function loadSw({ cached = {}, net = () => new Response('[]', { status: 200 }) } = {}) {
  const listeners = {};
  const cacheOps = [];
  const fetched = [];
  const key = (r) => String(r.url ?? r);
  const cache = { match: async (r) => cached[key(r).replace(/^https:\/\/someone\.github\.io\/cashflow\//, '')]?.clone(), put: async (r) => { cacheOps.push(['put', key(r)]); }, addAll: async () => {} };
  const sandbox = {
    self: { location: { origin: 'https://someone.github.io' }, addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting() {}, clients: { claim() {} } },
    caches: { open: async (name) => { cacheOps.push(['open', name]); return cache; }, keys: async () => [], delete: async () => true, match: async () => undefined },
    fetch: async (req) => { fetched.push(String(req.url ?? req)); return net(req); },
    Request, Response, URL, Promise, console, setTimeout, clearTimeout,
  };
  vm.runInNewContext(read('sw.js'), sandbox);
  return {
    cacheOps, fetched,
    dispatch(url, method = 'GET') {
      let responded = false;
      listeners.fetch({ request: { url, method, mode: 'cors' }, respondWith: () => { responded = true; } });
      return responded;
    },
    /** The Response the worker answers with (or null if it lets the request through). */
    async respond(url) {
      let out = null;
      listeners.fetch({ request: new Request(url), respondWith: (p) => { out = p; } });
      return out && await out;
    },
  };
}

test('sw.js passes sync traffic straight through: never intercepted, never cached', async () => {
  const sw = loadSw();
  const urls = [
    'https://abcdefgh.supabase.co/rest/v1/entries?select=id,data,updated_at,deleted_at,synced_at&order=synced_at.asc',
    'https://abcdefgh.supabase.co/auth/v1/token?grant_type=password',
    'http://127.0.0.1:54321/rest/v1/accounts?select=id', // local fake server
  ];
  for (const u of urls) {
    assert.equal(sw.dispatch(u, 'GET'), false, `GET ${u} must not be handled by the worker`);
    assert.equal(sw.dispatch(u, 'POST'), false, `POST ${u} must not be handled by the worker`);
  }
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(sw.cacheOps, [], 'no cache was opened or written for sync requests');
  // Control: the rates host IS handled (stale-while-revalidate), proving the harness sees responses.
  assert.equal(sw.dispatch('https://api.frankfurter.dev/v1/latest?base=GBP&symbols=INR'), true);
});

test('sync modules and config are precached (shipped); supabase/ and the fake servers are not', () => {
  const list = computePrecache(root);
  for (const f of ['js/sync.js', 'js/supabase-lite.js', 'js/config.js', 'js/sync-config.js', 'js/ui/settings-sync.js']) assert.ok(list.includes(f), f);
  assert.ok(!list.some((p) => p.startsWith('supabase/') || p.startsWith('scripts/')));
});

test('pages.yml stages only shipped paths: never supabase/, scripts/ or tests/', () => {
  const yml = read('../.github/workflows/cashflow-pages.yml');
  const staged = [];
  for (const [, args] of yml.matchAll(/^\s*cp\s+(?:-r\s+)?(.+?)\s+_site\/?\s*$/gm)) staged.push(...args.split(/\s+/));
  assert.ok(staged.length > 0);
  for (const bad of ['supabase', 'scripts', 'tests', '.', '*']) assert.ok(!staged.includes(bad) && !staged.some((s) => s.startsWith(`${bad}/`)), `stages ${bad}`);
  assert.doesNotMatch(yml, /supabase/);
});

test('schema.sql: ten owner-only synced tables, text ids, composite key, RLS enabled AND forced, anon locked out', () => {
  const sql = read('supabase/schema.sql').toLowerCase();
  assert.doesNotMatch(sql, /drop table|truncate/);
  for (const t of TABLES) {
    const ddl = sql.match(new RegExp(`create table if not exists public\\.${t} \\(([\\s\\S]*?)\\n\\);`));
    assert.ok(ddl, `${t} table`);
    const body = ddl[1].replace(/\s+/g, ' ');
    assert.match(body, /user_id uuid not null default auth\.uid\(\)/);
    assert.match(body, /\bid text not null/);
    assert.doesNotMatch(body, /\bid uuid/);
    assert.match(body, /data jsonb not null/);
    assert.match(body, /updated_at timestamptz not null/);
    assert.match(body, /deleted_at timestamptz,/);
    assert.match(body, /primary key \(user_id, id\)/);
    assert.match(sql, new RegExp(`on public\\.${t} \\(user_id, updated_at\\)`));
    assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security;`));
    assert.match(sql, new RegExp(`alter table public\\.${t} force row level security;`));
    for (const cmd of ['select', 'insert', 'update', 'delete']) {
      const pol = sql.match(new RegExp(`create policy ${t}_${cmd}_own on public\\.${t} for ${cmd} to authenticated ([^;]+);`));
      assert.ok(pol, `${t} ${cmd} policy`);
      if (cmd !== 'insert') assert.match(pol[1], /using \(user_id = auth\.uid\(\)\)/);
      if (cmd === 'insert' || cmd === 'update') assert.match(pol[1], /with check \(user_id = auth\.uid\(\)\)/);
    }
    assert.match(sql, new RegExp(`revoke all on table public\\.${t} from anon, public, authenticated;\\ngrant select, insert, update, delete on table public\\.${t} to authenticated;`), `${t}: revoke everything, then the narrow grant`);
    assert.match(sql, new RegExp(`grant select, insert, update, delete on table public\\.${t} to authenticated;`));
    assert.match(sql, new RegExp(`create trigger ${t}_sync_guard before insert or update on public\\.${t}`));
  }
  assert.match(sql, /least\(new\.updated_at, now\(\) \+ interval '5 minutes'\)/);
  assert.match(sql, /if new\.updated_at < least\(old\.updated_at, now\(\) \+ interval '5 minutes'\) then[\s\S]{0,400}?return null;/);
  // Setup steps for the owner are at the top.
  const head = read('supabase/schema.sql').slice(0, 2500);
  assert.match(head, /Ten synced tables \(accounts, entries, rules, goals, settings, habits, habit_logs, spaces, boards, tasks\)/);
  assert.match(head, /Run the whole file again/);
  assert.equal((sql.match(/create table if not exists/g) ?? []).length, TABLES.length + 1, 'the synced tables + calendar_feeds');
  for (const step of ['SQL Editor', 'Add user', 'Allow new users to sign up', 'Project URL', 'anon public', 'js/config.js']) assert.ok(head.includes(step), step);
});

/** The part of schema.sql under a table's own header line, up to the next one. */
function block(t) {
  const m = read('supabase/schema.sql').match(new RegExp(`\\n-- -{20,} ${t}\\n([\\s\\S]*?)(?=\\n-- -{20,} |$)`));
  assert.ok(m, `${t} block`);
  return m[1].trim();
}

test('schema.sql: the to-do tables are the goals table under another name', () => {
  const goals = block('goals').replaceAll('goals', 'TABLE');
  assert.ok(goals.length > 1000);
  for (const t of ['spaces', 'boards', 'tasks']) assert.equal(block(t).replaceAll(t, 'TABLE'), goals, t);
});

test('schema.sql: calendar_feeds is owner-only, one row per user, unique token hash, no anon access', () => {
  const sql = block('calendar_feeds').replace(/^\s*--.*$/gm, '').replace(/\s+/g, ' ');
  assert.ok(sql.includes('create table if not exists public.calendar_feeds ( user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade, token_hash text not null, include_notes boolean not null default false, created_at timestamptz not null default now() );'));
  assert.ok(sql.includes('create unique index if not exists calendar_feeds_token_hash_idx on public.calendar_feeds (token_hash);'));
  // From RLS to the grants it is the goals block too, minus the sync trigger.
  const rules = (s) => s.replace(/\s+/g, ' ').replace(/^.*?(?=alter table)/, '').replace(/drop trigger.*?cashflow_sync_guard\(\); /, '').replace(/-- Start from nothing.*?privilege\. /, '').trim();
  assert.equal(rules(sql).replaceAll('calendar_feeds', 'TABLE'), rules(block('goals')).replaceAll('goals', 'TABLE'));
  assert.doesNotMatch(sql, /to anon|to public|trigger/);
});

test('schema.sql: the calendar function (service_role) may read exactly the four tables it needs, and only read', () => {
  const raw = read('supabase/schema.sql');
  const sql = raw.replace(/--.*$/gm, '');
  const grants = sql.match(/[^;]*\bservice_role\b[^;]*;/g) ?? [];
  assert.equal(grants.length, 1, 'one statement mentions service_role');
  assert.equal(grants[0].replace(/\s+/g, ' ').trim(), 'grant select on table public.spaces, public.boards, public.tasks, public.calendar_feeds to service_role;');
  assert.doesNotMatch(grants[0], /anon|authenticated|public;/);
  assert.equal(block('calendar function access').replace(/--.*$/gm, '').trim(), grants[0].trim(), 'in its own last section');
  assert.match(raw.slice(0, raw.indexOf('create or replace function')), /service_role[^\n]*read[\s\S]{0,200}Edge Function/);
});

test('schema.sql can be run again on a live project: nothing is dropped but what is recreated right after', () => {
  const sql = read('supabase/schema.sql').replace(/--.*$/gm, '');
  assert.doesNotMatch(sql, /drop (table|column|function|index|schema)|truncate|delete from|insert into|\bupdate public|disable row level/i);
  assert.doesNotMatch(sql, /create (table|index|unique index) (?!if not exists)/i);
  for (const kind of ['policy', 'trigger']) {
    const names = (verb) => [...sql.matchAll(new RegExp(`${verb} (\\w+)[^;]*? on (public\\.\\w+)`, 'g'))].map((m) => `${m[1]} ${m[2]}`).sort();
    const made = names(`create ${kind}`);
    assert.ok(made.length >= 10);
    assert.deepEqual(names(`drop ${kind} if exists`), made);
  }
});

// ---------------------------------------------------------------- I1: setup edits only js/config.js
import { mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { computeVersion, readSwVersion } from '../scripts/gen-precache.mjs';

test('editing only js/config.js (the setup step) leaves VERSION unchanged, so CI passes without npm run precache', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cashflow-config-'));
  try {
    for (const p of ['css', 'js', 'icons', 'index.html', 'manifest.webmanifest', 'sw.js']) cpSync(join(root, p), join(dir, p), { recursive: true });
    const before = computeVersion(dir);
    assert.equal(before, readSwVersion(read('sw.js')));
    writeFileSync(join(dir, 'js/config.js'), "export const SUPABASE_URL = 'https://abcdefghij.supabase.co';\nexport const SUPABASE_ANON_KEY = 'public-anon-key-placeholder';\n");
    assert.equal(computeVersion(dir), before, 'config.js is not hashed');
    writeFileSync(join(dir, 'js/sync.js'), `${read('js/sync.js')}\n// change`);
    assert.notEqual(computeVersion(dir), before, 'any other shipped file still is');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.ok(computePrecache(root).includes('js/config.js'), 'still precached for offline use');
});

test('sw.js serves js/config.js network-first (fresh setup values), falling back to the cached copy offline', async () => {
  const BASE = 'https://someone.github.io/cashflow/';
  const fresh = loadSw({ cached: { 'js/config.js': new Response('old') }, net: () => new Response('new', { status: 200 }) });
  assert.equal(await (await fresh.respond(`${BASE}js/config.js`)).text(), 'new');
  assert.ok(fresh.cacheOps.some(([op, u]) => op === 'put' && u.endsWith('js/config.js')), 'the cached copy is refreshed');
  const offline = loadSw({ cached: { 'js/config.js': new Response('old') }, net: () => { throw new TypeError('offline'); } });
  assert.equal(await (await offline.respond(`${BASE}js/config.js`)).text(), 'old');
  // Every other app file stays cache-first.
  const other = loadSw({ cached: { 'js/sync.js': new Response('cached') }, net: () => new Response('net') });
  assert.equal(await (await other.respond(`${BASE}js/sync.js`)).text(), 'cached');
});

test('sync status row is a polite live region; the app wires the cross-tab store channel', () => {
  const ui = read('js/ui/settings-sync.js');
  assert.match(ui, /class: 'set-row is-disabled sync-status', role: 'status', 'aria-live': 'polite'/);
  assert.match(read('js/app.js'), /new BroadcastChannel\('cashflow-store-changed'\)/);
  const app = read('js/app.js');
  assert.match(app, /createStore\(db, \{ channel \}\)/);
  // round 4: a blocked upgrade shows a message (and carries on); a newer version elsewhere asks for a reload
  assert.match(app, /openDb\('cashflow', \{ onBlocked: \(\) => blockedScreen\(app\), onVersionChange: versionChangedNotice \}\)/);
  assert.match(app, /'MICKEY is open in another tab or window\. Close it \(or reload it\) to finish updating\./);
  assert.match(app, /Reload to continue/);
  // round 5: the merge sheet closes itself when another tab made its question moot
  assert.match(read('js/ui/settings-sync.js'), /sync\.subscribe\(\(\) => \{\s*if \(decided \|\| sync\.info\(\)\.pendingMerge\) return;/);
  // round 5: announced by screen readers (an alert region is announced when inserted with its text)
  assert.match(app, /function blockedScreen[\s\S]{0,200}role: 'alert'/);
});
