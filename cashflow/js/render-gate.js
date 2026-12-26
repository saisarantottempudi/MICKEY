// The router's render gate, apart from the DOM so it can be tested: only the newest render commits, and
// nothing is built or put on screen while the app is locked, even if the lock lands during loadView.
/**
 * route() -> name; loadView(name) -> Promise<module>; commit(name, module, opts) builds and shows the
 * view. A module may export hold(redraw) -> true to put off a redraw while the user is dragging something
 * on it; it then calls redraw() once that is over. Navigation (focus) is never put off.
 * Returns render(opts), which never rejects (onError gets the error).
 */
export function createRenderGate({ route, loadView, isLocked, commit, onError }) {
  let token = 0;
  return async function render(opts = {}) {
    if (isLocked()) return; // unlocking renders the then-current route
    const name = route();
    const mine = ++token;
    try {
      const mod = await loadView(name);
      if (mine !== token || isLocked()) return;
      if (!opts.focus && mod?.hold?.(() => render())) return;
      commit(name, mod, opts);
    } catch (e) { onError(e); }
  };
}
