// Route table and hash parsing (pure, tested). The router in app.js renders the view for a route.
export const ROUTES = {
  launcher: { title: 'MICKEY', icon: 'home' },
  home: { title: 'Home', icon: 'home' },
  transactions: { title: 'Activity', icon: 'activity' },
  accounts: { title: 'Accounts', icon: 'accounts' },
  insights: { title: 'Insights', icon: 'insights' },
  goals: { title: 'Goals', icon: 'goals' },
  habits: { title: 'Habits', icon: 'habits' },
  settings: { title: 'Settings', icon: 'settings' },
  add: { title: 'Add', icon: 'plus' },
  todos: { title: 'To-dos', icon: 'todos' },
  privacy: { title: 'Privacy', icon: 'info' },
  cookies: { title: 'Cookies', icon: 'info' },
  terms: { title: 'Terms', icon: 'info' },
};
/** Pages that belong to no module. */
export const LEGAL = ['privacy', 'cookies', 'terms'];
export const MORE = ['insights', 'goals', 'habits', 'settings'];

/** The modules behind the launcher's three tiles, and the routes each one owns. */
export const MODULES = {
  cashflow: ['home', 'transactions', 'accounts', 'insights', 'goals', 'settings', 'add'],
  habits: ['habits'],
  todos: ['todos'],
};

/** Route name -> 'cashflow' | 'habits' | 'todos', or 'launcher' for the launcher and unknown routes. */
export const moduleOf = (name) => Object.keys(MODULES).find((m) => MODULES[m].includes(name)) ?? 'launcher';

export function documentTitle(name) {
  if (name === 'launcher') return 'MICKEY';
  if (name === 'home') return 'Cashflow';
  const title = Object.hasOwn(ROUTES, name) ? ROUTES[name].title : 'Not found';
  return `${title} · ${moduleOf(name) === 'cashflow' ? 'Cashflow' : 'MICKEY'}`;
}

/** '#/transactions?x=1' -> 'transactions'; '' -> 'launcher'; anything unknown -> 'notfound'. */
export function parseRoute(hash) {
  const name = String(hash ?? '').replace(/^#\/?/, '').split(/[/?]/)[0];
  if (!name) return 'launcher';
  return Object.hasOwn(ROUTES, name) ? name : 'notfound';
}

// ---------------------------------------------------------------- to-dos sub-routes
/** Views of a board: '#/todos/<boardId>?view=...'. The first is the default. */
export const BOARD_VIEWS = ['board', 'table', 'calendar'];

/** '#/todos' -> Today (boardId null); '#/todos/<boardId>?view=table' -> that board. Never throws. */
export function parseTodosRoute(hash) {
  const [path, query = ''] = String(hash ?? '').replace(/^#\/?/, '').split('?');
  const raw = path.split('/')[1] ?? '';
  let boardId = raw;
  try { boardId = decodeURIComponent(raw); } catch { /* malformed: no board has this id */ }
  const view = new URLSearchParams(query).get('view');
  return { boardId: boardId || null, view: BOARD_VIEWS.includes(view) ? view : BOARD_VIEWS[0] };
}

export function todosHref(boardId = null, view = BOARD_VIEWS[0]) {
  if (!boardId) return '#/todos';
  return `#/todos/${encodeURIComponent(boardId)}${view === BOARD_VIEWS[0] ? '' : `?view=${view}`}`;
}
