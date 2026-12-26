import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { importFileProblem, IMPORT_MAX_BYTES } from '../js/backup.js';
import { handle, createLimiter } from '../supabase/functions/calendar-feed/handler.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const html = read('index.html');
const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] ?? '';
const directive = (name) => csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `))?.slice(name.length + 1);

test('security: the page only runs its own scripts and only talks to the services it names', () => {
  assert.equal(directive('default-src'), "'self'");
  assert.equal(directive('object-src'), "'none'");
  assert.equal(directive('base-uri'), "'none'");
  assert.equal(directive('form-action'), "'none'");
  assert.equal(directive('connect-src'), "'self' https://*.supabase.co https://api.frankfurter.dev https://api.frankfurter.app");
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|http:/);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<script'), 'the policy comes before any script');
});

test('security: the one inline script is allowed by its exact hash', () => {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(inline.length, 1);
  assert.equal(directive('script-src'), `'self' 'sha256-${createHash('sha256').update(inline[0]).digest('base64')}'`);
});

test('security: the app refuses to run inside another site’s frame', () => {
  assert.match(read('js/app.js'), /window\.self !== window\.top/);
});

test('security: an imported file must be a .json of sensible size', () => {
  assert.equal(importFileProblem({ name: 'backup.json', size: 1000 }), null);
  assert.equal(importFileProblem({ name: 'BACKUP.JSON', size: IMPORT_MAX_BYTES }), null);
  assert.match(importFileProblem({ name: 'photo.png', size: 1000 }), /\.json/);
  assert.match(importFileProblem({ name: 'backup.json', size: IMPORT_MAX_BYTES + 1 }), /too big/);
});

test('security: the limiter allows a burst, then refuses until the window passes, per caller', () => {
  let t = 0;
  const allow = createLimiter({ max: 2, windowMs: 1000, now: () => t });
  assert.deepEqual([allow('a'), allow('a'), allow('a'), allow('b')], [true, true, false, true]);
  t = 1000;
  assert.equal(allow('a'), true);
});

test('security: the calendar link logs refusals without the address, and slows a flood', async () => {
  const logged = [];
  const real = console.warn;
  console.warn = (...a) => logged.push(a.join(' '));
  try {
    const deps = { lookupFeed: async () => null, loadTasks: async () => { throw new Error('unused'); }, now: () => '' };
    const req = () => new Request('https://x.example/f?t=SECRETTOKEN');
    assert.equal((await handle(req(), deps)).status, 404);
    const res = await handle(req(), { ...deps, allow: () => false });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '60');
  } finally { console.warn = real; }
  assert.deepEqual(logged, ['calendar-feed: refused a link that does not work', 'calendar-feed: too many requests']);
});

test('security: a caller can’t dodge the limit by claiming another address', async () => {
  const seenBy = [];
  const deps = { lookupFeed: async () => null, loadTasks: async () => null, now: () => '', allow: (c) => { seenBy.push(c); return false; } };
  for (const forged of ['1.1.1.1', '2.2.2.2']) {
    await handle(new Request('https://x.example/f?t=a', { headers: { 'x-forwarded-for': `${forged}, 9.9.9.9` } }), deps);
  }
  assert.deepEqual(seenBy, ['9.9.9.9', '9.9.9.9']);
});

test('security: filling the limiter drops the oldest caller only', () => {
  const allow = createLimiter({ max: 1, windowMs: 1000, now: () => 0, size: 2 });
  assert.equal(allow('a'), true);
  assert.equal(allow('b'), true);
  assert.equal(allow('c'), true);
  assert.equal(allow('b'), false, 'still counted');
  assert.equal(allow('c'), false, 'still counted');
});

test('security: one working link is limited too, before the tasks are read', async () => {
  const token = 'A'.repeat(43);
  const hash = createHash('sha256').update(token).digest('hex');
  let loads = 0;
  const res = await handle(new Request(`https://x.example/f?t=${token}`), {
    lookupFeed: async () => ({ user_id: 'u', token_hash: hash, include_notes: false }),
    loadTasks: async () => { loads += 1; return { tasks: [], boards: [], spaces: [] }; },
    now: () => '2026-05-20T00:00:00.000Z', allowFeed: () => false,
  });
  assert.deepEqual([res.status, loads], [429, 0]);
});

test('security: strangers flooding the address limit can’t lock out a working link', async () => {
  const token = 'A'.repeat(43);
  const hash = createHash('sha256').update(token).digest('hex');
  const res = await handle(new Request(`https://x.example/f?t=${token}`), {
    lookupFeed: async () => ({ user_id: 'u', token_hash: hash, include_notes: false }),
    loadTasks: async () => ({ tasks: [], boards: [], spaces: [] }),
    now: () => '2026-05-20T00:00:00.000Z', allow: () => false,
  });
  assert.equal(res.status, 200);
});

test('publish rules: a shared link has a title, description and preview picture', () => {
  for (const tag of ['og:title', 'og:description', 'og:image', 'twitter:card']) assert.match(html, new RegExp(`(property|name)="${tag}" content="[^"]+"`), tag);
  assert.ok(readFileSync(new URL('../icons/preview.png', import.meta.url)).length > 10000);
});

test('publish rules: no screen-height jumps, and the focus ring is never switched off', () => {
  for (const f of ['base', 'sheet', 'entry', 'lock', 'launcher', 'calendar']) {
    const css = read(`css/${f}.css`);
    assert.doesNotMatch(css, /\d(dvh|vh)\b/, f);
    // One agreed exception: the page area itself (not a control), where the ring showed as lines down the page.
    for (const rule of css.match(/[^{}]*\{[^}]*outline:\s*(none|0)[^}]*\}/g) ?? []) {
      if (/(^|\*\/)\s*main\.main:focus\s*\{/.test(rule.trim())) continue;
      assert.match(rule, /:not\(:focus-visible\)/, `${f}: ${rule.trim()}`);
    }
  }
});
