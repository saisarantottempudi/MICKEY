// Route table and hash parsing (pure, tested). The router in app.js renders the view for a route.
export const ROUTES = {
  home: { title: 'Home', icon: 'home' },
  transactions: { title: 'Activity', icon: 'activity' },
  accounts: { title: 'Accounts', icon: 'accounts' },
  insights: { title: 'Insights', icon: 'insights' },
  goals: { title: 'Goals', icon: 'goals' },
  habits: { title: 'Habits', icon: 'habits' },
  settings: { title: 'Settings', icon: 'settings' },
  add: { title: 'Add', icon: 'plus' },
};
export const MORE = ['insights', 'goals', 'habits', 'settings'];

/** '#/transactions?x=1' -> 'transactions'; '' -> 'home'; anything unknown -> 'notfound'. */
export function parseRoute(hash) {
  const name = String(hash ?? '').replace(/^#\/?/, '').split(/[/?]/)[0];
  if (!name) return 'home';
  return Object.hasOwn(ROUTES, name) ? name : 'notfound';
}
