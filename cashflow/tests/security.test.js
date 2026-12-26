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
    let looked = 0;
    const res = await handle(req(), { ...deps, allow: () => false, lookupFeed: async () => { looked += 1; return null; } });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '60');
    assert.equal(looked, 0, 'a refused caller never reaches the database');
  } finally { console.warn = real; }
  assert.deepEqual(logged, ['calendar-feed: refused a link that does not work', 'calendar-feed: too many requests']);
});
