// Bootstrap + router only. Views follow the contract documented at the top of js/ui/dom.js.
import { snapshot, play, slide, navDirection, startMotion, moveTabIndicator } from './motion.js';
import { openDb } from './db.js';
import { createStore } from './store.js';
import { refreshRates } from './rates-refresh.js';
import { today } from './format.js';
import { h, icon, openSheet, toast } from './ui/dom.js';
import { registerSW } from './sw-register.js';
import { applyTheme } from './ui/theme.js';
import { createLock } from './ui/lock.js';
import { createRenderGate } from './render-gate.js';
import { slotOf } from './greeting.js';
import { createDayWatch } from './day-watch.js';
import { bufferMigration } from './settings-logic.js';
import { ROUTES, MORE, parseRoute, moduleOf, documentTitle } from './routes.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { resolveSyncConfig } from './sync-config.js';
import { requestPersist } from './backup.js';

// The host can't send frame-ancestors, so the app refuses to run framed (a clickjacking guard).
if (window.self !== window.top) {
  document.body.textContent = 'Open MICKEY in its own tab.';
  throw new Error('framed');
}

const routeName = () => parseRoute(location.hash);
const navigate = (hash) => { if (location.hash !== hash) location.hash = hash; };

// ---------------------------------------------------------------- shell
function navLink(name, cls) {
  const r = ROUTES[name];
  return h('a', { href: `#/${name}`, class: cls, dataset: { route: name } }, icon(r.icon), h('span', null, r.title));
}

function openMore() {
  const close = openSheet(h('ul', { class: 'more-list' }, MORE.map((name) => h('li', null,
    h('a', { href: `#/${name}`, class: 'more-link', onClick: () => close() },
      icon(ROUTES[name].icon), h('span', null, ROUTES[name].title), icon('chevron', { size: 20 }))))),
  { title: 'More' });
}

/** The way back to the launcher, in every module's chrome. */
const brandLink = () => h('a', { class: 'brand', href: '#/', 'aria-label': 'MICKEY start page' },
  h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), h('span', null, 'MICKEY'));

/**
 * Returns {shell, main, setChrome(route)}. Cashflow gets the sidebar (desktop) or top bar and tab bar;
 * other modules and unknown routes get the top bar only; the launcher gets none. A module can bring its
 * own navigation (extra: {side, top} from its chrome(ctx)): side replaces the top bar from 768px.
 */
function buildShell() {
  const main = h('main', { id: 'main', class: 'main', tabindex: '-1' });
  const topSlot = h('div', { class: 'topbar-slot' });
  const topbar = h('header', { class: 'topbar' }, brandLink(), topSlot);
  const sideSlot = h('div');
  const moduleSide = h('nav', { class: 'module-side', 'aria-label': 'Spaces and boards' }, brandLink(), sideSlot);
  const sidebar = h('nav', { class: 'sidebar', 'aria-label': 'Main' },
    brandLink(),
    h('a', { href: '#/add', class: 'btn btn-primary sidebar-add', dataset: { route: 'add' } }, icon('plus', { size: 20 }), 'Add'),
    h('ul', { class: 'sidebar-list' },
      ['home', 'transactions', 'accounts', 'insights', 'goals', 'habits', 'settings'].map((n) => h('li', null, navLink(n, 'side-link')))));
  const tabbar = h('nav', { class: 'tabbar', 'aria-label': 'Main' },
    navLink('home', 'tab'),
    navLink('transactions', 'tab'),
    h('a', { href: '#/add', class: 'tab tab-add', dataset: { route: 'add' }, 'aria-label': 'Add' },
      h('span', { class: 'tab-add-disc' }, icon('plus'))),
    navLink('accounts', 'tab'),
    h('span', { class: 'tab-mark', 'aria-hidden': 'true', hidden: true }),
    h('button', { type: 'button', class: 'tab', dataset: { route: 'more' }, onClick: openMore, 'aria-haspopup': 'dialog' },
      icon('more'), h('span', null, 'More')));
  // Skip link: first Tab stop. Hash routing owns location.hash, so it focuses <main> without navigating.
  const skip = h('a', {
    class: 'skip-link', href: '#main',
    onClick: (e) => { e.preventDefault(); main.focus(); main.scrollIntoView({ block: 'start' }); },
  }, 'Skip to content');
  const shell = h('div', { class: 'shell' }, skip, main);
  function setChrome(route, extra = null) {
    const mod = moduleOf(route);
    document.documentElement.dataset.module = mod; // the toast region, outside the shell, needs it too
    // Added and removed around <main>, which stays put and keeps its focus and scroll.
    if (route === 'launcher') topbar.remove(); else if (!topbar.parentNode) skip.after(topbar);
    if (mod !== 'cashflow') { sidebar.remove(); tabbar.remove(); } else if (!sidebar.parentNode) { skip.after(sidebar); main.after(tabbar); }
    topSlot.replaceChildren(...(extra?.top ? [extra.top] : []));
    const scroll = moduleSide.scrollTop;
    sideSlot.replaceChildren(...(extra?.side ? [extra.side] : []));
    if (!extra?.side) moduleSide.remove(); else if (!moduleSide.parentNode) main.before(moduleSide); else moduleSide.scrollTop = scroll;
    document.documentElement.toggleAttribute('data-side', !!extra?.side);
  }
  return { shell, main, setChrome, rebuilt: [main, sideSlot, topSlot] };
}

function markActive(name) {
  for (const el of document.querySelectorAll('[data-route]')) {
    const r = el.dataset.route;
    const active = r === name || (r === 'more' && MORE.includes(name));
    el.classList.toggle('is-active', active);
    if (el.tagName === 'A') {
      if (r === name) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
    }
  }
}

function notFound() {
  return h('section', { class: 'placeholder' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon('info', { size: 28 })),
    h('h1', null, 'This page doesn’t exist'),
    h('p', { class: 'muted' }, 'The link may be old or mistyped. Everything you’ve recorded is still here.'),
    h('a', { class: 'btn btn-primary', href: '#/home' }, 'Go to Home'));
}

/** For a route without a screen module (none today; see VIEWS). */
function placeholder(name) {
  const r = ROUTES[name];
  return h('section', { class: 'placeholder' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon(r.icon, { size: 28 })),
    h('h1', null, r.title),
    h('p', { class: 'muted' }, `${r.title} is coming soon. Your data is safe on this device in the meantime.`),
    h('a', { class: 'btn', href: '#/' }, 'Back to MICKEY'));
}

// ---------------------------------------------------------------- router
// Views re-render from scratch on every store change; keep keyboard focus on the "same" control
// (same tag + accessible name or text) so e.g. toggling currency doesn't drop focus to <body>.
const nameOf = (el) => el.getAttribute('aria-label') || el.textContent.trim();
function focusKey(root) {
  const el = document.activeElement;
  if (!el || el === root || !root.contains(el)) return null;
  return { root, tag: el.tagName, name: nameOf(el), id: el.id };
}
function restoreFocus({ root, ...key }) {
  const match = (key.id && root.querySelector(`#${CSS.escape(key.id)}`))
    || [...root.querySelectorAll(key.tag)].find((el) => nameOf(el) === key.name);
  // In a radio group the newly checked option should get focus, not the one that was clicked away from.
  const radio = match?.getAttribute('role') === 'radio'
    ? match.closest('[role="radiogroup"]')?.querySelector('[aria-checked="true"]') : null;
  (radio ?? match)?.focus({ preventScroll: true });
}

// Routes whose screen module exists: add a route name here when its module ships. Routes not listed show
// the quiet "Coming soon" placeholder without a network request; a listed module that fails to load or
// evaluate (syntax error, throwing import) is logged and shows the error panel.
const VIEWS = new Set(['launcher', 'home', 'add', 'transactions', 'accounts', 'insights', 'goals', 'habits', 'settings', 'todos', 'privacy', 'cookies', 'terms']);
// Route -> module file when they differ (default: js/ui/<route>.js).
const VIEW_FILES = { add: 'add-entry', privacy: 'legal', cookies: 'legal', terms: 'legal' };

const modules = new Map();
function loadView(name) {
  if (name === 'notfound') return Promise.resolve({ notFound: true });
  if (!VIEWS.has(name)) return Promise.resolve({ placeholder: true });
  if (!modules.has(name)) {
    modules.set(name, import(`./ui/${VIEW_FILES[name] ?? name}.js`).catch((err) => {
      console.warn('view module failed to load', name, err);
      modules.delete(name); // allow a retry on the next render
      return { failed: true };
    }));
  }
  return modules.get(name);
}

function errorPanel() {
  return h('section', { class: 'placeholder' }, h('h1', null, 'Something went wrong'),
    h('p', { class: 'muted' }, 'This screen couldn’t be shown. Your data is unchanged.'),
    h('a', { class: 'btn', href: '#/' }, 'Back to MICKEY'));
}

function createRouter(store, { main, setChrome, rebuilt }, extras) {
  // The stamp also changes with the time of day, so the launcher's greeting moves on in an app left open.
  const stamp = () => `${today()} ${slotOf(new Date().getHours()).key}`;
  const dayWatch = createDayWatch({ render: () => render(), today: stamp });
  let shown = null; // route on screen
  startMotion();
  let previous = null; // hash before the current route, null after a direct load
  window.addEventListener('hashchange', (e) => {
    try { previous = new URL(e.oldURL).hash || '#/'; } catch { previous = null; }
  });
  function commit(name, mod, { focus = false }) {
    let view;
    let extra = null;
    const day = today();
    dayWatch.seen(stamp());
    try {
      const ctx = { store, navigate, today: day, previous, ...extras };
      if (mod.notFound) view = notFound();
      else if (mod.placeholder) view = placeholder(name);
      else if (typeof mod.render === 'function') { view = mod.render(ctx); extra = mod.chrome?.(ctx) ?? null; }
      else throw new Error(mod.failed ? 'module failed to load' : 'module has no render()');
    } catch (e) {
      console.error(`view ${name} failed`, e);
      view = errorPanel();
    }
    const refocus = focus ? null : rebuilt.map(focusKey).find(Boolean);
    setChrome(name, extra);
    const before = shown === name ? snapshot(main) : null;
    main.replaceChildren(view);
    if (refocus) restoreFocus(refocus);
    markActive(name);
    moveTabIndicator(document.querySelector('.tabbar'));
    play(main, before);
    slide(main, navDirection(shown, name));
    shown = name;
    document.title = documentTitle(name);
    if (focus) {
      // A route that opened a sheet (#/add) keeps focus inside it; otherwise focus the new screen.
      if (!document.activeElement?.closest('.sheet-root')) main.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }
  const render = createRenderGate({
    route: routeName, loadView, isLocked: extras.lock.locked, commit, onError: (e) => console.error('render failed', e),
  });
  dayWatch.start();
  return { render };
}

// ---------------------------------------------------------------- service worker
// One update toast at a time: a prompt that's still on screen isn't shown again on a return.
let updateToastUntil = 0;
function updateToast(msg, onClick) {
  if (Date.now() < updateToastUntil) return;
  const timeout = 60000;
  updateToastUntil = Date.now() + timeout;
  toast(msg, { timeout, action: { label: 'Reload', onClick: () => { updateToastUntil = 0; onClick(); } } });
}

function registerServiceWorker() {
  // Off localhost always; on localhost only with ?sw=1 (see js/sw-register.js).
  registerSW({
    sw: navigator.serviceWorker, loc: location, doc: document,
    onUpdate: (accept) => updateToast('A new version of MICKEY is ready.', accept),
    // Another tab accepted the update: this tab keeps what's on screen until the user reloads.
    onUpdated: (reloadNow) => { updateToastUntil = 0; updateToast('Update installed. Reload to finish.', reloadNow); },
  });
}

// ---------------------------------------------------------------- sync
/**
 * Sync starts only when js/config.js (or, on localhost, ?sync=) holds a valid project. The modules are
 * loaded lazily so a fully local app never loads them, and any failure here leaves the app working
 * without sync. Never blocks first paint.
 */
async function startSync(store, extras, router) {
  if (!extras.syncConfig.ok) return;
  try {
    const [{ createSupabaseLite }, { createSync }, { createFeedLink }] = await Promise.all([import('./supabase-lite.js'), import('./sync.js'), import('./calendar-feed.js')]);
    const client = createSupabaseLite({ url: extras.syncConfig.url, anonKey: extras.syncConfig.anonKey });
    const sync = createSync(client, store);
    extras.sync = sync;
    extras.feed = createFeedLink({ client, sync, url: extras.syncConfig.url });
    // Settings shows sync state; Home's backup reminder hides while sync is active.
    sync.subscribe(() => { if (['settings', 'home'].includes(routeName())) router.render(); });
    router.render();
    await sync.resume();
  } catch (e) {
    console.warn('sync unavailable', e?.message ?? e);
  }
}

// ---------------------------------------------------------------- boot
/**
 * Shown while a tab still running the previous version keeps the database from upgrading. role=alert:
 * announced when inserted with its text (a status region must exist before its text to be read).
 */
function blockedScreen(app) {
  app.replaceChildren(h('main', { id: 'main', class: 'main' }, h('section', { class: 'placeholder', role: 'alert' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon('lock', { size: 28 })),
    h('h1', null, 'Finishing an update'),
    h('p', { class: 'muted' }, 'MICKEY is open in another tab or window. Close it (or reload it) to finish updating.'),
    h('p', { class: 'muted' }, 'Your data is safe. This page carries on by itself as soon as the other one is closed.'),
    h('button', { type: 'button', class: 'btn btn-primary', onClick: () => location.reload() }, 'Try again'))));
}
/** A newer version took over the database in another tab: this tab can no longer save. */
function versionChangedNotice() {
  toast('MICKEY was updated in another tab. Reload to continue.', { timeout: 24 * 3600e3, action: { label: 'Reload', onClick: () => location.reload() } });
}

async function boot() {
  const app = document.getElementById('app');
  let store;
  let router;
  const extras = { sync: null, feed: null, syncConfig: resolveSyncConfig({ url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY }, location), lock: null };
  // First of all: with a PIN set, only the lock screen is in the page. The rest of boot carries on
  // behind it (data, sync), but no view is rendered until it is unlocked.
  extras.lock = createLock({ getStore: () => store, getSync: () => extras.sync, onUnlock: () => router?.render() });
  extras.lock.start();
  extras.lock.subscribe(() => { if (routeName() === 'settings') router?.render(); });
  try {
    // Other tabs of the app share this IndexedDB: they are told about every write and reload (js/store.js).
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('cashflow-store-changed') : null;
    // If blocked, the open just waits (no error); the screen is replaced as soon as boot carries on.
    const db = await openDb('cashflow', { onBlocked: () => blockedScreen(app), onVersionChange: versionChangedNotice });
    store = await createStore(db, { channel });
  } catch (e) {
    console.error('storage unavailable', e);
    app.replaceChildren(h('main', { id: 'main', class: 'main' }, h('section', { class: 'placeholder', role: 'alert' },
      h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon('lock', { size: 28 })),
      h('h1', null, 'MICKEY can’t open its storage'),
      h('p', { class: 'muted' }, 'MICKEY keeps everything on this device, and this browser is blocking that storage right now. Private browsing, a storage setting, or a full disk can cause this.'),
      h('p', { class: 'muted' }, 'Try a normal (non-private) window, or check that site data is allowed for this page, then try again.'),
      h('button', { type: 'button', class: 'btn btn-primary', onClick: () => location.reload() }, 'Try again'))));
    return;
  }
  applyTheme(store.state.settings.theme);
  // A buffer saved before it had its own currency was in the display currency of the time: pin it.
  const migrate = bufferMigration(store.state.settings);
  if (migrate) store.setSettings(migrate).catch((e) => console.warn('buffer migration failed', e));
  const shell = buildShell();
  app.replaceChildren(shell.shell);
  shell.setChrome(routeName()); // navigation is there while the first view loads
  router = createRouter(store, shell, extras);
  // Ask the browser not to evict our storage: at boot, and again once the first real account exists.
  const hasRealAccount = (s) => s.accounts.some((a) => !a.deletedAt && !a.isDemo);
  let hadRealAccount = hasRealAccount(store.state);
  requestPersist();
  store.subscribe((s) => {
    applyTheme(s.settings.theme);
    if (!hadRealAccount && hasRealAccount(s)) { hadRealAccount = true; requestPersist().then(() => router.render()); }
    router.render();
  });
  window.addEventListener('hashchange', () => router.render({ focus: true }));
  await router.render();
  registerServiceWorker();
  refreshRates(store); // never blocks first paint
  startSync(store, extras, router);
}

boot();
