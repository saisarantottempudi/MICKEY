// Bootstrap + router only. Views follow the contract documented at the top of js/ui/dom.js.
import { openDb } from './db.js';
import { createStore } from './store.js';
import { refreshRates } from './rates-refresh.js';
import { today } from './format.js';
import { h, icon, openSheet, toast } from './ui/dom.js';
import { registerSW } from './sw-register.js';
import { applyTheme } from './ui/theme.js';
import { createLock } from './ui/lock.js';
import { createRenderGate } from './render-gate.js';
import { bufferMigration } from './settings-logic.js';
import { ROUTES, MORE, parseRoute } from './routes.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { resolveSyncConfig } from './sync-config.js';
import { requestPersist } from './backup.js';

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

function buildShell() {
  const main = h('main', { id: 'main', class: 'main', tabindex: '-1' });
  const sidebar = h('nav', { class: 'sidebar', 'aria-label': 'Main' },
    h('a', { class: 'brand', href: '#/home', 'aria-label': 'Cashflow home' },
      h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), h('span', null, 'Cashflow')),
    h('a', { href: '#/add', class: 'btn btn-primary sidebar-add', dataset: { route: 'add' } }, icon('plus', { size: 20 }), 'Add'),
    h('ul', { class: 'sidebar-list' },
      ['home', 'transactions', 'accounts', 'insights', 'goals', 'habits', 'settings'].map((n) => h('li', null, navLink(n, 'side-link')))));
  const tabbar = h('nav', { class: 'tabbar', 'aria-label': 'Main' },
    navLink('home', 'tab'),
    navLink('transactions', 'tab'),
    h('a', { href: '#/add', class: 'tab tab-add', dataset: { route: 'add' }, 'aria-label': 'Add' },
      h('span', { class: 'tab-add-disc' }, icon('plus'))),
    navLink('accounts', 'tab'),
    h('button', { type: 'button', class: 'tab', dataset: { route: 'more' }, onClick: openMore, 'aria-haspopup': 'dialog' },
      icon('more'), h('span', null, 'More')));
  // Skip link: first Tab stop. Hash routing owns location.hash, so it focuses <main> without navigating.
  const skip = h('a', {
    class: 'skip-link', href: '#main',
    onClick: (e) => { e.preventDefault(); main.focus(); main.scrollIntoView({ block: 'start' }); },
  }, 'Skip to content');
  const shell = h('div', { class: 'shell' }, skip, sidebar, main, tabbar);
  return { shell, main };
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

function placeholder(name) {
  const r = ROUTES[name];
  return h('section', { class: 'placeholder' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon(r.icon, { size: 28 })),
    h('h1', null, r.title),
    h('p', { class: 'muted' }, `${r.title} is coming soon. Your data is safe on this device in the meantime.`),
    h('a', { class: 'btn', href: '#/home' }, 'Back to Home'));
}

// ---------------------------------------------------------------- router
// Views re-render from scratch on every store change; keep keyboard focus on the "same" control
// (same tag + accessible name or text) so e.g. toggling currency doesn't drop focus to <body>.
const nameOf = (el) => el.getAttribute('aria-label') || el.textContent.trim();
function focusKey(main) {
  const el = document.activeElement;
  if (!el || el === main || !main.contains(el)) return null;
  return { tag: el.tagName, name: nameOf(el), id: el.id };
}
function restoreFocus(main, key) {
  const match = (key.id && main.querySelector(`#${CSS.escape(key.id)}`))
    || [...main.querySelectorAll(key.tag)].find((el) => nameOf(el) === key.name);
  // In a radio group the newly checked option should get focus, not the one that was clicked away from.
  const radio = match?.getAttribute('role') === 'radio'
    ? match.closest('[role="radiogroup"]')?.querySelector('[aria-checked="true"]') : null;
  (radio ?? match)?.focus({ preventScroll: true });
}

// Routes whose screen module exists. Tasks 9-11 add their route name here when they ship the module.
// Routes not listed show the quiet "Coming soon" placeholder without a network request; a listed module
// that fails to load or evaluate (syntax error, throwing import) is logged and shows the error panel.
const VIEWS = new Set(['home', 'add', 'transactions', 'accounts', 'insights', 'goals', 'habits', 'settings']);
// Route -> module file when they differ (default: js/ui/<route>.js).
const VIEW_FILES = { add: 'add-entry' };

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
    h('a', { class: 'btn', href: '#/home' }, 'Back to Home'));
}

function createRouter(store, main, extras) {
  let previous = null; // hash before the current route, null after a direct load
  window.addEventListener('hashchange', (e) => {
    try { previous = new URL(e.oldURL).hash || '#/home'; } catch { previous = null; }
  });
  function commit(name, mod, { focus = false }) {
    let view;
    try {
      if (mod.notFound) view = notFound();
      else if (mod.placeholder) view = placeholder(name);
      else if (typeof mod.render === 'function') view = mod.render({ store, navigate, today: today(), previous, ...extras });
      else throw new Error(mod.failed ? 'module failed to load' : 'module has no render()');
    } catch (e) {
      console.error(`view ${name} failed`, e);
      view = errorPanel();
    }
    const refocus = focus ? null : focusKey(main);
    main.replaceChildren(view);
    if (refocus) restoreFocus(main, refocus);
    markActive(name);
    document.title = name === 'home' ? 'Cashflow' : `${ROUTES[name]?.title ?? 'Not found'} · Cashflow`;
    if (focus) {
      // A route that opened a sheet (#/add) keeps focus inside it; otherwise focus the new screen.
      if (!document.activeElement?.closest('.sheet-root')) main.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }
  return {
    render: createRenderGate({
      route: routeName, loadView, isLocked: extras.lock.locked, commit, onError: (e) => console.error('render failed', e),
    }),
  };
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
    onUpdate: (accept) => updateToast('A new version of Cashflow is ready.', accept),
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
    const [{ createSupabaseLite }, { createSync }] = await Promise.all([import('./supabase-lite.js'), import('./sync.js')]);
    const client = createSupabaseLite({ url: extras.syncConfig.url, anonKey: extras.syncConfig.anonKey });
    const sync = createSync(client, store);
    extras.sync = sync;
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
    h('p', { class: 'muted' }, 'Cashflow is open in another tab or window. Close it (or reload it) to finish updating.'),
    h('p', { class: 'muted' }, 'Your data is safe. This page carries on by itself as soon as the other one is closed.'),
    h('button', { type: 'button', class: 'btn btn-primary', onClick: () => location.reload() }, 'Try again'))));
}
/** A newer version took over the database in another tab: this tab can no longer save. */
function versionChangedNotice() {
  toast('Cashflow was updated in another tab. Reload to continue.', { timeout: 24 * 3600e3, action: { label: 'Reload', onClick: () => location.reload() } });
}

async function boot() {
  const app = document.getElementById('app');
  let store;
  let router;
  const extras = { sync: null, syncConfig: resolveSyncConfig({ url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY }, location), lock: null };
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
      h('h1', null, 'Cashflow can’t open its storage'),
      h('p', { class: 'muted' }, 'Cashflow keeps everything on this device, and this browser is blocking that storage right now. Private browsing, a storage setting, or a full disk can cause this.'),
      h('p', { class: 'muted' }, 'Try a normal (non-private) window, or check that site data is allowed for this page, then try again.'),
      h('button', { type: 'button', class: 'btn btn-primary', onClick: () => location.reload() }, 'Try again'))));
    return;
  }
  applyTheme(store.state.settings.theme);
  // A buffer saved before it had its own currency was in the display currency of the time: pin it.
  const migrate = bufferMigration(store.state.settings);
  if (migrate) store.setSettings(migrate).catch((e) => console.warn('buffer migration failed', e));
  const { shell, main } = buildShell();
  app.replaceChildren(shell);
  router = createRouter(store, main, extras);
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
