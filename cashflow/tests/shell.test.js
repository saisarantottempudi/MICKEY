import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseRoute } from '../js/routes.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

test('manifest has standalone display, name, theme_color and required icons', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.display, 'standalone');
  assert.equal(m.name, 'MICKEY');
  assert.equal(m.short_name, 'MICKEY');
  assert.ok(m.theme_color);
  const sizes = m.icons.map((i) => i.sizes);
  assert.ok(sizes.includes('192x192'));
  assert.ok(sizes.includes('512x512'));
  assert.ok(m.icons.some((i) => i.purpose && i.purpose.includes('maskable')));
});

test('index.html links manifest, has viewport-fit=cover and apple-touch-icon', () => {
  const html = read('index.html');
  assert.match(html, /<link[^>]+rel="manifest"/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /<link[^>]+rel="apple-touch-icon"/);
  assert.match(html, /<div id="app">/);
  assert.match(html, /name="theme-color"/);
});

test('every path listed in sw.js PRECACHE exists on disk', () => {
  const src = read('sw.js');
  const m = src.match(/const PRECACHE\s*=\s*\[([\s\S]*?)\]/);
  assert.ok(m, 'PRECACHE array literal not found');
  const paths = [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
  assert.ok(paths.length > 0);
  for (const p of paths) {
    if (p === './' || p === '/') continue;
    assert.ok(existsSync(join(root, p.replace(/^\.?\//, ''))), `missing: ${p}`);
  }
});

test('tokens.css defines required custom properties for light and dark', () => {
  const css = read('css/tokens.css');
  for (const t of ['bg', 'surface', 'text', 'muted', 'accent', 'positive', 'warning', 'danger', 'radius', 'space-1', 'space-8']) {
    assert.match(css, new RegExp(`--${t}:`), `--${t}`);
  }
  assert.match(css, /prefers-color-scheme:\s*dark/);
  assert.match(css, /\[data-theme="dark"\]/);
  assert.match(css, /\[data-theme="light"\]/);
});

test('sw.js caches cross-origin only for an explicit rates host allowlist', () => {
  const src = read('sw.js');
  assert.match(src, /api\.frankfurter\.dev/);
  assert.match(src, /api\.frankfurter\.app/);
  assert.doesNotMatch(src, /\(frankfurter\|exchangerate\|rates\)/);
  assert.doesNotMatch(src, /\/\(?[^\n]*\brates\)?\/i/);
});

// ---------------------------------------------------------------- offline completeness (Task 12)
import { readdirSync, statSync } from 'node:fs';
import { computePrecache, computeVersion, readSwPrecache, readSwVersion } from '../scripts/gen-precache.mjs';

const walk = (dir) => readdirSync(join(root, dir)).filter((f) => !f.startsWith('.')).flatMap((f) => {
  const p = `${dir}/${f}`;
  return statSync(join(root, p)).isDirectory() ? walk(p) : [p];
});

test('sw.js PRECACHE includes every file under js/ and css/ (recursive) plus the shell', () => {
  const list = readSwPrecache(read('sw.js'));
  for (const f of [...walk('js'), ...walk('css')]) assert.ok(list.includes(f), `PRECACHE missing ${f} (run npm run precache)`);
  for (const f of ['./', 'index.html', 'manifest.webmanifest']) assert.ok(list.includes(f), `PRECACHE missing ${f}`);
});

test('sw.js PRECACHE includes every icon the manifest and index.html reference', () => {
  const list = readSwPrecache(read('sw.js'));
  const m = JSON.parse(read('manifest.webmanifest'));
  const icons = [...m.icons.map((i) => i.src), ...(m.shortcuts ?? []).flatMap((s) => (s.icons ?? []).map((i) => i.src))];
  for (const [, href] of read('index.html').matchAll(/<link[^>]+href="(icons\/[^"]+)"/g)) icons.push(href);
  assert.ok(icons.length >= 4);
  for (const i of icons) assert.ok(list.includes(i), `PRECACHE missing ${i}`);
});

test('sw.js PRECACHE has no duplicates and matches the generated list exactly', () => {
  const list = readSwPrecache(read('sw.js'));
  assert.equal(new Set(list).size, list.length, 'duplicate PRECACHE entries');
  assert.deepEqual(list, computePrecache(root), 'PRECACHE drifted from disk: run npm run precache');
});

test('sw.js VERSION is the content hash of the precached files (bumps on every shipped change)', () => {
  const v = readSwVersion(read('sw.js'));
  assert.match(v, /^[0-9a-f]{10}$/);
  assert.equal(v, computeVersion(root), 'shipped files changed: run npm run precache to bump VERSION');
});

test('pages.yml stages every top-level file and directory the app loads', () => {
  const yml = read('../.github/workflows/cashflow-pages.yml');
  const staged = new Set();
  for (const [, args] of yml.matchAll(/^\s*cp\s+(?:-r\s+)?(.+?)\s+_site\/?\s*;?\s*(?:fi)?\s*$/gm)) {
    for (const a of args.split(/\s+/)) staged.add(a);
  }
  const tops = new Set(computePrecache(root).filter((p) => p !== './').map((p) => p.split('/')[0]));
  tops.add('sw.js');
  for (const t of tops) assert.ok(staged.has(t), `pages.yml does not stage ${t}`);
});

test('manifest: relative start_url/scope, any orientation, categories, shortcuts to real routes', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.start_url, './');
  assert.equal(m.scope, './');
  assert.equal(m.orientation, 'any');
  assert.ok(m.short_name && m.short_name.length <= 12);
  assert.ok(Array.isArray(m.categories) && m.categories.includes('finance'));
  const app = read('js/routes.js');
  const urls = m.shortcuts.map((s) => s.url);
  assert.ok(urls.includes('./#/add'));
  assert.ok(urls.includes('./#/add?mode=afford'));
  for (const s of m.shortcuts) {
    assert.ok(s.name && s.short_name, 'shortcut names');
    const route = s.url.replace(/^\.\/#\//, '').split(/[/?]/)[0];
    assert.equal(parseRoute(s.url.slice(s.url.indexOf('#'))), route, 'shortcut resolves through the router');
    assert.match(app, new RegExp(`\\b${route}: \\{ title`), `unknown route ${route}`);
  }
  assert.match(read('js/ui/add-entry.js'), /mode=afford/);
  // Launch colours match the light paper so the splash doesn't flash a different colour.
  const bg = read('css/tokens.css').match(/--bg:\s*(#[0-9a-f]{6})/i)[1].toLowerCase();
  assert.equal(m.background_color.toLowerCase(), bg);
});

test('index.html: media-qualified theme-color for light and dark, iOS standalone meta', () => {
  const html = read('index.html');
  assert.match(html, /name="theme-color"[^>]+media="\(prefers-color-scheme: light\)"/);
  assert.match(html, /name="theme-color"[^>]+media="\(prefers-color-scheme: dark\)"/);
  assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
  assert.match(html, /name="apple-mobile-web-app-title" content="MICKEY"/);
  assert.match(html, /<title>MICKEY<\/title>/);
  assert.match(html, /href="css\/launcher\.css"/);
  assert.match(html, /name="apple-mobile-web-app-status-bar-style"/);
  assert.match(html, /<script type="module" src="js\/app\.js">/);
});

test('sw.js only ever deletes its own caches (the Pages origin is shared with other sites)', () => {
  const src = read('sw.js');
  const prefix = src.match(/const PREFIX\s*=\s*'([^']+)'/);
  assert.ok(prefix, 'PREFIX constant');
  assert.equal(prefix[1], 'cashflow-');
  assert.match(src, /const CACHE = `\$\{PREFIX\}shell-\$\{VERSION\}`/);
  assert.match(src, /const RATES_CACHE = `\$\{PREFIX\}rates-cache`/);
  const activate = src.slice(src.indexOf("addEventListener('activate'"), src.indexOf("addEventListener('fetch'"));
  assert.match(activate, /startsWith\(PREFIX\)/, 'activate filters by prefix');
  assert.match(src, /const OLD_CACHES = \['cashflow-rates'\]/, 'old rates cache name listed');
  assert.match(activate, /OLD_CACHES\.map\(\(k\) => caches\.delete\(k\)\)/, 'old rates cache name removed explicitly');
});

test('messages that speak for the whole app name MICKEY, not one of its modules', () => {
  for (const f of ['js/app.js', 'js/sync.js', 'js/sync-config.js', 'js/backup-validate.js', 'js/ui/lock.js', 'js/ui/settings.js', 'js/ui/settings-data.js', 'js/ui/settings-security.js', 'js/ui/settings-sync.js']) {
    const code = read(f).replace(/^\s*(\/\/|\/?\*).*$/gm, '');
    assert.deepEqual(code.split('\n').filter((l) => /Cashflow/.test(l)).map((l) => l.trim()), [], f);
  }
});
