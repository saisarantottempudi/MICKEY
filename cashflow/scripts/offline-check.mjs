// Headless offline + update-flow check for the service worker. Dev tool, not shipped, no dependencies:
// it reuses a playwright-core and Chromium already on this machine (npx cache / ms-playwright cache)
// and exits with a clear message if they aren't there.
//
//   node scripts/offline-check.mjs
//   PLAYWRIGHT_CORE=/path/to/playwright-core CHROMIUM=/path/to/chrome node scripts/offline-check.mjs
//
// It copies the shipped files to a temp folder and serves them from there (so the update test can
// change a file without touching the repo), then checks, on http://localhost:<port>/?sw=1:
//   1. install: the SW takes control and precaches every PRECACHE path
//   2. offline reload of every route (with demo data), and Escape-closable sheets
//   3. cold load in a brand-new tab while offline
//   4. update: a shipped change shows "ready" in both tabs; the tab that accepts reloads,
//      the other tab does not reload and shows "Update installed"; old caches are removed.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, mkdtempSync, cpSync, appendFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env.PORT) || 8131;
const base = `http://localhost:${port}`;

function findPlaywrightCore() {
  if (process.env.PLAYWRIGHT_CORE && existsSync(process.env.PLAYWRIGHT_CORE)) return process.env.PLAYWRIGHT_CORE;
  const npx = join(homedir(), '.npm', '_npx');
  if (!existsSync(npx)) return null;
  for (const d of readdirSync(npx)) {
    const p = join(npx, d, 'node_modules', 'playwright-core');
    if (existsSync(p)) return p;
  }
  return null;
}
function findChromium() {
  if (process.env.CHROMIUM && existsSync(process.env.CHROMIUM)) return process.env.CHROMIUM;
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!existsSync(cache)) return null;
  for (const d of readdirSync(cache).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    for (const arch of ['chrome-mac-arm64', 'chrome-mac']) {
      const exe = join(cache, d, arch, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}

const pwPath = findPlaywrightCore();
const exe = findChromium();
if (!pwPath || !exe) {
  console.error('offline-check: needs an existing playwright-core and Chromium (none found).');
  console.error('  Set PLAYWRIGHT_CORE and CHROMIUM, or run any `npx playwright ...` once to populate the caches.');
  process.exit(2);
}
const { chromium } = createRequire(import.meta.url)(pwPath);

// Serve a temp copy of the shipped app.
const site = mkdtempSync(join(tmpdir(), 'cashflow-offline-'));
for (const f of ['index.html', 'manifest.webmanifest', 'sw.js', 'css', 'icons', 'js']) cpSync(join(repo, f), join(site, f), { recursive: true });
mkdirSync(join(site, 'scripts'));
cpSync(join(repo, 'scripts', 'serve.mjs'), join(site, 'scripts', 'serve.mjs'));
cpSync(join(repo, 'scripts', 'gen-precache.mjs'), join(site, 'scripts', 'gen-precache.mjs'));
const server = spawn(process.execPath, [join(site, 'scripts', 'serve.mjs')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 400));

const results = [];
const ok = (name, pass, detail = '') => { results.push({ name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const ROUTES = ['#/', '#/home', '#/transactions', '#/accounts', '#/insights', '#/goals', '#/habits', '#/todos', '#/todos/demo-board', '#/settings', '#/add', '#/add?mode=afford', '#/nope'];

const browser = await chromium.launch({ executablePath: exe });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route(/frankfurter/, (r) => r.abort()); // no network rates: exercise the fallback path
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // 1. install
  await page.goto(`${base}/?sw=1#/home`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 15000 });
  const inst = await page.evaluate(async () => {
    const keys = await caches.keys();
    const shell = keys.find((k) => k.startsWith('cashflow-shell-'));
    return { keys, cached: shell ? (await (await caches.open(shell)).keys()).length : 0 };
  });
  const listed = (await (await fetch(`${base}/sw.js`)).text()).match(/const PRECACHE = \[([\s\S]*?)\]/)[1].match(/'[^']+'/g).length;
  ok('install: controlled, shell cache holds every PRECACHE path', inst.cached === listed, `${inst.cached}/${listed} in ${inst.keys.join(', ')}`);
  await page.getByRole('button', { name: 'Try demo data' }).click();
  await page.waitForTimeout(600);

  // 2. offline reload, every route
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('main h1');
  for (const r of ROUTES) {
    await page.evaluate((h) => { location.hash = h; }, r);
    await page.waitForTimeout(450);
    const s = await page.evaluate(() => ({
      h1: document.querySelector('main h1')?.textContent ?? '',
      sheet: document.querySelector('.sheet-title')?.textContent ?? '',
      // The start page's two not-yet-built tiles say "Coming soon" on purpose; a screen that does is broken.
      broken: /Something went wrong/i.test(document.querySelector('main')?.textContent ?? '')
        || /coming soon/i.test([...document.querySelectorAll('main > :not(.launcher)')].map((e) => e.textContent).join(' ')),
    }));
    ok(`offline ${r}`, Boolean(s.h1) && !s.broken, `h1 "${s.h1}"${s.sheet ? `, sheet "${s.sheet}"` : ''}`);
    if (s.sheet) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
  }
  const rateNote = await page.evaluate(() => { location.hash = '#/home'; return new Promise((r) => setTimeout(() => r(/placeholder exchange rate|rates may be|stale/i.test(document.body.textContent)), 400)); });
  ok('offline FX: placeholder/stale rate notice shown, no NaN', rateNote && !(await page.evaluate(() => /NaN/.test(document.body.textContent))));

  // 3. cold load in a new tab, offline
  const cold = await ctx.newPage();
  await cold.goto(`${base}/#/accounts`);
  await cold.waitForSelector('main h1', { timeout: 10000 });
  const c = await cold.evaluate(() => ({ h1: document.querySelector('main h1').textContent, rows: document.querySelectorAll('.acc-row').length, controlled: Boolean(navigator.serviceWorker.controller) }));
  ok('cold load offline in a new tab', c.controlled && c.rows > 0, `h1 "${c.h1}", ${c.rows} accounts, controlled ${c.controlled}`);
  await cold.close();
  await ctx.setOffline(false);

  // 4. update flow with two tabs
  await page.goto(`${base}/?sw=1#/home`);
  await page.waitForSelector('main h1');
  const tabB = await ctx.newPage();
  await tabB.goto(`${base}/?sw=1#/settings`);
  await tabB.waitForSelector('main h1');
  await page.evaluate(() => { window.__mark = 'A'; });
  await tabB.evaluate(() => { window.__mark = 'B'; });
  const before = await page.evaluate(() => caches.keys());
  appendFileSync(join(site, 'css', 'tokens.css'), '\n/* offline-check update probe */\n');
  await new Promise((resolve, reject) => {
    const g = spawn(process.execPath, [join(site, 'scripts', 'gen-precache.mjs')], { stdio: 'ignore' });
    g.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('gen-precache failed'))));
  });
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await page.waitForSelector('.toast-action', { timeout: 15000 });
  await tabB.waitForSelector('.toast-action', { timeout: 15000 });
  const promptA = await page.textContent('.toast');
  const promptB = await tabB.textContent('.toast');
  ok('update: both tabs prompt', /new version/i.test(promptA) && /new version/i.test(promptB), `"${promptA.trim()}"`);
  const reloaded = page.waitForEvent('load', { timeout: 15000 });
  await page.click('.toast-action');
  await reloaded;
  await page.waitForSelector('main h1');
  ok('update: accepting tab reloaded', (await page.evaluate(() => window.__mark)) === undefined);
  await tabB.waitForFunction(() => /Update installed/.test(document.querySelector('.toast-region')?.textContent ?? ''), null, { timeout: 10000 });
  ok('update: other tab kept its page and shows "Update installed"', (await tabB.evaluate(() => window.__mark)) === 'B',
    `"${(await tabB.evaluate(() => [...document.querySelectorAll('.toast')].pop()?.textContent ?? '')).trim()}"`);
  const after = await page.evaluate(() => caches.keys());
  ok('update: old shell cache deleted, only cashflow- caches remain', !after.includes(before.find((k) => k.startsWith('cashflow-shell-'))) && after.every((k) => k.startsWith('cashflow-')), after.join(', '));
  ok('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  ok('run completed', false, e.message);
} finally {
  await browser.close();
  server.kill();
  rmSync(site, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
