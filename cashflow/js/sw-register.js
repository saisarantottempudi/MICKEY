// Service worker registration and the "update ready" flow. DOM-free so it can be tested with fakes.
//
// Update model: a new sw.js installs and WAITS while the old one keeps serving the old cache, so a
// running page never mixes old and new modules. onUpdate(accept) is called once a new version is
// ready; accept() tells it to take over, and only the tab that accepted reloads. Other open tabs get
// onUpdated(reloadNow) instead (a notice with its own Reload), so nobody loses what they're typing.
// A missed or dismissed prompt comes back whenever the app returns to the front.

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];

/** Off-localhost always; on localhost only with ?sw=1 (offline testing in development). */
export function swAllowed({ hostname, search }) {
  if (!LOCAL_HOSTS.includes(hostname)) return true;
  return new URLSearchParams(search).get('sw') === '1';
}

export async function registerSW({ sw, loc, onUpdate, onUpdated = () => {}, reload = () => loc.reload(), doc = null }) {
  if (!sw || !swAllowed(loc)) return null;
  let reg;
  try { reg = await sw.register('sw.js'); } catch (e) { console.warn('service worker registration failed', e); return null; }

  let accepted = false;
  let shownFor = null; // the waiting worker the current prompt is about (one prompt per worker per return)
  const prompt = (worker) => {
    if (!worker || shownFor === worker) return;
    shownFor = worker;
    onUpdate(() => { accepted = true; worker.postMessage({ type: 'SKIP_WAITING' }); });
  };
  if (reg.waiting && sw.controller) prompt(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    if (!w) return;
    w.addEventListener('statechange', () => { if (w.state === 'installed' && sw.controller) prompt(w); });
  });

  // First install claims the page without a reload. A later takeover reloads this tab only if the user
  // accepted here; otherwise it shows a notice once. (A first-install page sees one claim first.)
  let controlled = Boolean(sw.controller);
  let handled = false;
  sw.addEventListener('controllerchange', () => {
    const firstClaim = !controlled;
    controlled = true;
    if (firstClaim || handled) return;
    handled = true;
    if (accepted) reload();
    else onUpdated(() => reload());
  });

  // Installed apps rarely navigate: on every return to the front, look for a new version and bring back
  // a prompt that was missed or dismissed.
  doc?.addEventListener('visibilitychange', () => {
    if (doc.visibilityState !== 'visible') return;
    try { reg.update()?.catch?.(() => {}); } catch { /* offline: try again next time */ }
    if (reg.waiting && sw.controller && !accepted) { shownFor = null; prompt(reg.waiting); }
  });
  return reg;
}
