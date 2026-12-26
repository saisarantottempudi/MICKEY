// Runs the calendar function's generated file (supabase/functions/calendar-feed/index.ts) in Node, with
// stand-ins for Deno and for the project's REST API. NOT shipped; tests and scripts/fake-supabase.mjs only.

/** code: the text of index.ts (plain JavaScript). Returns its request handler: Request -> Promise<Response>. */
export function loadFunction(code, { env, fetch }) {
  let handler = null;
  const Deno = { env: { get: (name) => env[name] }, serve: (fn) => { handler = fn; } };
  new Function('Deno', 'fetch', `'use strict';\n${code}`)(Deno, fetch);
  return handler;
}

/** fetch() for the reads the function makes as service_role, answered from createFakeBackend(). maxRows: the project's own limit per reply. */
export function fakeRest(backend, serviceKey, { maxRows = 1000 } = {}) {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  return async (input, init = {}) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    if (headers.get('apikey') !== serviceKey || headers.get('authorization') !== `Bearer ${serviceKey}`) return reply(401, { message: 'Invalid API key' });
    if ((init.method ?? 'GET') !== 'GET') return reply(403, { message: 'permission denied' }); // the grant is select only
    const table = url.pathname.replace('/rest/v1/', '');
    const q = Object.fromEntries(url.searchParams);
    const { select, limit, order, ...filters } = q;
    if (table === 'calendar_feeds') {
      const { token_hash: hash, ...rest } = filters;
      if (!hash?.startsWith('eq.') || Object.keys(rest).length) return reply(400, { message: 'unsupported filter' });
      const row = backend.feeds.byHash(hash.slice(3));
      return reply(200, row ? [row] : []);
    }
    const { user_id: user, deleted_at: deleted, id, ...rest } = filters;
    if (!['spaces', 'boards', 'tasks'].includes(table)) return reply(403, { message: 'permission denied' });
    if (!user?.startsWith('eq.') || (deleted && deleted !== 'is.null') || (id && !id.startsWith('gt.')) || order !== 'id.asc' || Object.keys(rest).length) return reply(400, { message: 'unsupported filter' });
    const rows = backend.select(user.slice(3), table, { liveOnly: !!deleted })
      .sort((a, b) => (a.id < b.id ? -1 : 1)).filter((r) => !id || r.id > id.slice(3)).slice(0, Math.min(Number(limit), maxRows));
    return reply(200, rows.map((r) => Object.fromEntries(select.split(',').map((k) => [k, r[k]]))));
  };
}
