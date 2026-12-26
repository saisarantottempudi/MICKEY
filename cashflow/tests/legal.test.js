import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { LEGAL_PAGES } from '../js/legal-text.js';
import { parseRoute, moduleOf, documentTitle } from '../js/routes.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const text = (key) => JSON.stringify(LEGAL_PAGES[key]);

test('legal: each page has its own address, outside Cashflow', () => {
  assert.deepEqual(Object.keys(LEGAL_PAGES), ['privacy', 'cookies', 'terms']);
  for (const key of Object.keys(LEGAL_PAGES)) {
    assert.equal(parseRoute(`#/${key}`), key);
    assert.equal(moduleOf(key), 'launcher');
    assert.ok(documentTitle(key).endsWith(' · MICKEY'), key);
  }
});

test('legal: the privacy page names every outside service the app can talk to', () => {
  for (const name of ['GitHub Pages', 'frankfurter.dev', 'Supabase', 'IP address', 'ico.org.uk']) assert.ok(text('privacy').includes(name), name);
});

test('legal: every name the app saves in browser storage is listed on the cookies page', () => {
  const keys = new Set();
  for (const dir of ['js', 'js/ui']) {
    for (const f of readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((n) => n.endsWith('.js') && n !== 'legal-text.js')) {
      for (const [, k] of read(`${dir}/${f}`).matchAll(/'(cashflow\.[A-Za-z.]+)'/g)) keys.add(k);
    }
  }
  assert.ok(keys.size >= 5);
  for (const k of keys) assert.ok(text('cookies').includes(k), k);
});

test('legal: the pages are reachable from the start page, Settings and the sign-in form', () => {
  for (const f of ['js/ui/launcher.js', 'js/ui/settings.js']) assert.match(read(f), /legalLinks\(\)/, f);
  assert.match(read('js/ui/settings-sync.js'), /#\/privacy/);
});
