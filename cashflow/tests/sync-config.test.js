// Sync configuration: committed placeholders, URL shape validation, and the localhost-only test override.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../js/config.js';
import { readFileSync } from 'node:fs';
import { resolveSyncConfig, SETUP_STEPS, isSupabaseProjectUrl, isSecretKey } from '../js/sync-config.js';
import { execFileSync } from 'node:child_process';

const prod = { hostname: 'someone.github.io', search: '' };

// The committed config is either the empty placeholder (sync off) or the owner's real PUBLIC values.
// A service-role / secret key would give anyone full database access from a public repo: always refused.
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.c2lnbmF0dXJl`;
const SECRET_PREFIX = ['sb', 'secret', ''].join('_'); // built at runtime so the repo scan below never sees one

test('committed config: both empty (sync off) OR a valid project URL with a public, non-secret key', () => {
  const r = resolveSyncConfig({ url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY }, prod);
  if (!SUPABASE_URL && !SUPABASE_ANON_KEY) {
    assert.deepEqual(r, { ok: false, reason: 'unset' });
    return;
  }
  assert.ok(isSupabaseProjectUrl(SUPABASE_URL), 'SUPABASE_URL must be https://<project-ref>.supabase.co');
  assert.ok(typeof SUPABASE_ANON_KEY === 'string' && SUPABASE_ANON_KEY.trim(), 'SUPABASE_ANON_KEY must be set with the URL');
  assert.equal(isSecretKey(SUPABASE_ANON_KEY), false, 'NEVER commit the service_role / secret key: use the anon public key');
  assert.equal(r.ok, true);
});

test('service-role and secret keys are recognised and refused by the config', () => {
  const url = 'https://abcdefghijkl.supabase.co';
  for (const key of [jwt({ iss: 'supabase', ref: 'abcdefghijkl', role: 'service_role' }), `${SECRET_PREFIX}AbCdEf0123456789xyz`, ` ${SECRET_PREFIX}x `]) {
    assert.equal(isSecretKey(key), true, key);
    assert.deepEqual(resolveSyncConfig({ url, anonKey: key }, prod), { ok: false, reason: 'secret' });
  }
  for (const key of [jwt({ iss: 'supabase', ref: 'abcdefghijkl', role: 'anon' }), 'sb_publishable_AbCdEf0123456789', 'not-a-jwt', 'a.b.c', 'eyJ.%%%.x']) {
    assert.equal(isSecretKey(key), false, key);
  }
  assert.equal(resolveSyncConfig({ url, anonKey: jwt({ role: 'anon' }) }, prod).ok, true);
});

test('no committed file contains a service-role JWT or a secret key', () => {
  const root = new URL('..', import.meta.url);
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(Boolean);
  assert.ok(files.length > 50);
  const hits = [];
  for (const f of files) {
    let text;
    try { text = readFileSync(new URL(f, root)).toString('utf8'); } catch { continue; }
    if (new RegExp(`${SECRET_PREFIX}[A-Za-z0-9_-]{10,}`).test(text)) hits.push(`${f}: secret key`);
    for (const [m] of text.matchAll(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g)) if (isSecretKey(m)) hits.push(`${f}: service_role JWT`);
  }
  assert.deepEqual(hits, []);
});

test('accepts https://<project>.supabase.co (trailing slash ok) and returns the bare origin', () => {
  for (const url of ['https://abcdefghijkl.supabase.co', 'https://abcdefghijkl.supabase.co/']) {
    assert.deepEqual(resolveSyncConfig({ url, anonKey: 'k' }, prod), { ok: true, url: 'https://abcdefghijkl.supabase.co', anonKey: 'k', local: false });
  }
});

test('rejects any other host or shape, so tokens never go to an arbitrary server', () => {
  const bad = [
    'http://abc.supabase.co', // not https
    'https://supabase.co',
    'https://abc.supabase.co.evil.com',
    'https://evil.com/abc.supabase.co',
    'https://a.b.supabase.co',
    'https://abc.supabase.co:8443',
    'https://user:pw@abc.supabase.co',
    'https://abc.supabase.co/rest/v1',
    'https://abc.supabase.co/?x=1',
    'https://abc.supabase.co#x',
    'javascript:alert(1)',
    'abc.supabase.co',
    'https://127.0.0.1',
  ];
  for (const url of bad) assert.deepEqual(resolveSyncConfig({ url, anonKey: 'k' }, prod), { ok: false, reason: 'invalid' }, url);
  assert.deepEqual(resolveSyncConfig({ url: 'https://abc.supabase.co', anonKey: '' }, prod), { ok: false, reason: 'invalid' });
  assert.deepEqual(resolveSyncConfig({ url: '', anonKey: 'k' }, prod), { ok: false, reason: 'invalid' });
});

test('?sync= override works only on localhost / 127.0.0.1 and only towards a local http(s) server', () => {
  const search = '?sync=http://127.0.0.1:54321&key=test';
  assert.deepEqual(resolveSyncConfig({ url: '', anonKey: '' }, { hostname: '127.0.0.1', search }),
    { ok: true, url: 'http://127.0.0.1:54321', anonKey: 'test', local: true });
  assert.deepEqual(resolveSyncConfig({ url: '', anonKey: '' }, { hostname: 'localhost', search: '?sync=http://localhost:9000&key=t' }),
    { ok: true, url: 'http://localhost:9000', anonKey: 't', local: true });
  // Production: the URL parameter is ignored entirely (falls back to committed config).
  assert.deepEqual(resolveSyncConfig({ url: '', anonKey: '' }, { hostname: 'someone.github.io', search }), { ok: false, reason: 'unset' });
  assert.deepEqual(resolveSyncConfig({ url: 'https://abc.supabase.co', anonKey: 'k' }, { hostname: 'someone.github.io', search }),
    { ok: true, url: 'https://abc.supabase.co', anonKey: 'k', local: false });
  // Even on localhost, the override can't point at a remote host.
  assert.deepEqual(resolveSyncConfig({ url: '', anonKey: '' }, { hostname: '127.0.0.1', search: '?sync=https://evil.example&key=x' }), { ok: false, reason: 'invalid' });
  assert.deepEqual(resolveSyncConfig({ url: '', anonKey: '' }, { hostname: 'localhost.evil.com', search }), { ok: false, reason: 'unset' });
});

test('setup steps in the app match the ones in supabase/schema.sql', () => {
  const sql = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  const steps = SETUP_STEPS.join(' ');
  assert.match(steps, /\(11 tables\)/);
  for (const phrase of ['SQL Editor', 'Add user', 'Allow new users to sign up', 'Project URL', 'anon public', 'js/config.js', 'GitHub web editor', 'wait for the GitHub Pages deploy']) {
    assert.ok(steps.includes(phrase), `app steps: ${phrase}`);
    assert.ok(sql.includes(phrase), `schema.sql steps: ${phrase}`);
  }
});

test('fix round 1: the ?sync= override is ignored entirely once a real project is configured, even on localhost', () => {
  const real = { url: 'https://abcdefghijkl.supabase.co', anonKey: 'k' };
  for (const hostname of ['localhost', '127.0.0.1']) {
    assert.deepEqual(resolveSyncConfig(real, { hostname, search: '?sync=http://127.0.0.1:54321&key=test' }),
      { ok: true, url: 'https://abcdefghijkl.supabase.co', anonKey: 'k', local: false });
  }
  // A half-filled config is "configured" too: the override still doesn't apply.
  assert.deepEqual(resolveSyncConfig({ url: '', anonKey: 'k' }, { hostname: '127.0.0.1', search: '?sync=http://127.0.0.1:54321&key=test' }), { ok: false, reason: 'invalid' });
});
