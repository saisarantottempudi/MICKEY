// Local fake of the few Supabase endpoints Cashflow uses, for trying sync in a browser without any real
// service. NOT shipped, localhost only, in memory (everything is gone when it stops).
//   PORT=54321 node scripts/fake-supabase.mjs
// Then serve the app on two ports (two separate storage origins = two "devices"):
//   PORT=8081 node scripts/serve.mjs   and   PORT=8082 node scripts/serve.mjs
// and open http://127.0.0.1:8081/?sync=http://127.0.0.1:54321&key=test#/settings (and the same on 8082).
// The ?sync= override only works when the app itself is on localhost / 127.0.0.1 (js/sync-config.js).
//
// Test users (fake, exist only in this process): tester@example.test / fake-pass-123 and
// other@example.test / fake-pass-456 (a second account, for the another-account's-data check).
// Admin endpoints for demos (POST): /__admin/expire-access (next request gets 401 -> client refreshes),
// /__admin/revoke-all (refresh fails too -> app signs out), /__admin/down and /__admin/up (simulate an
// outage: connections are dropped), /__admin/slow?ms=N (delay data replies), GET /__admin/state (row counts), POST /__admin/put?table=t with a
// JSON row body (writes a row as-is, bypassing every check: to show how invalid cloud rows are handled).
// The calendar link works too: /functions/v1/calendar-feed?t=<token> runs the real generated function
// (supabase/functions/calendar-feed/index.ts) against this server's memory, e.g. with curl.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createFakeBackend } from './fake-backend.mjs';
import { loadFunction, fakeRest } from './fake-function.mjs';

const PORT = Number(process.env.PORT) || 54321;
const ANON_KEY = 'test';
const ACCESS_TTL_S = Number(process.env.ACCESS_TTL) || 3600;
const backend = createFakeBackend();
const USERS = [['tester@example.test', 'fake-pass-123'], ['other@example.test', 'fake-pass-456']];
for (const [e, p] of USERS) backend.addUser(e, p);

const SERVICE_KEY = randomBytes(18).toString('hex'); // made up at every start, like everything here
const calendarFeed = loadFunction(readFileSync(new URL('../supabase/functions/calendar-feed/index.ts', import.meta.url), 'utf8'), {
  env: { SUPABASE_URL: `http://127.0.0.1:${PORT}`, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY }, fetch: fakeRest(backend, SERVICE_KEY),
});
/** No API key or sign-in needed, as with "Verify JWT" off. */
async function functionRoute(req, res, url) {
  const out = await calendarFeed(new Request(url, { method: req.method }));
  log(req.method, 'calendar-feed', out.status);
  res.writeHead(out.status, Object.fromEntries(out.headers));
  res.end(Buffer.from(await out.arrayBuffer()));
}

const access = new Map(); // token -> {user, exp}
const refresh = new Map(); // token -> user
let down = false;
let slowMs = 0; // POST /__admin/slow?ms=N delays every REST data reply (to show races in a browser)
const tok = () => randomBytes(18).toString('hex');

function issue(user) {
  const a = tok();
  const r = tok();
  access.set(a, { user, exp: Date.now() + ACCESS_TTL_S * 1000 });
  refresh.set(r, user);
  return { access_token: a, refresh_token: r, token_type: 'bearer', expires_in: ACCESS_TTL_S, expires_at: Math.floor(Date.now() / 1000) + ACCESS_TTL_S, user: { id: user.id, email: user.email } };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'apikey, authorization, content-type, prefer, accept, range',
  'Access-Control-Expose-Headers': 'Content-Range',
};
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...CORS, 'Content-Type': 'application/json', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : null;
}
/** calendar_feeds: the signed-in user's own row. Like Supabase, PATCH and DELETE need a filter (user_id=eq.<id>). */
async function feedRoute(req, res, url, user) {
  const filter = url.searchParams.get('user_id');
  const own = !filter || filter === `eq.${user.id}`; // RLS: any other filter matches nothing
  const prefer = req.headers.prefer ?? '';
  const row = own ? backend.feeds.get(user.id) : null;
  log(req.method, 'calendar_feeds');
  if (req.method === 'GET') return send(res, 200, row ? [row] : []);
  if (req.method === 'POST') {
    const body = await readBody(req);
    const made = backend.feeds.put(user.id, Array.isArray(body) ? body[0] : body, { merge: prefer.includes('merge-duplicates') });
    return prefer.includes('return=representation') ? send(res, 201, [made]) : send(res, 201);
  }
  if (!filter) return send(res, 400, { message: `${req.method} requires a WHERE clause` });
  if (req.method === 'PATCH') { if (row) backend.feeds.put(user.id, { ...row, ...await readBody(req) }, { merge: true }); }
  else if (req.method === 'DELETE') { if (row) backend.feeds.delete(user.id); }
  else return send(res, 405, { message: 'method not allowed' });
  return prefer.includes('return=representation') ? send(res, 200, row ? [backend.feeds.get(user.id) ?? row] : []) : send(res, 204);
}
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a); // never logs tokens or bodies

createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const path = url.pathname;
  try {
    if (path.startsWith('/__admin/')) {
      const cmd = path.slice(9);
      if (cmd === 'expire-access') { for (const v of access.values()) v.exp = 0; }
      else if (cmd === 'revoke-all') { access.clear(); refresh.clear(); }
      else if (cmd === 'down') down = true;
      else if (cmd === 'up') down = false;
      else if (cmd === 'slow') slowMs = Math.min(Number(url.searchParams.get('ms')) || 0, 30000);
      else if (cmd === 'put') {
        const row = await readBody(req);
        const u = backend.authenticate(USERS[0][0], USERS[0][1]);
        const now = new Date().toISOString();
        backend.tables[url.searchParams.get('table')].set(`${u.id}|${row.id}`, { user_id: u.id, deleted_at: null, updated_at: now, ...row, synced_at: now });
      } else if (cmd !== 'state') return send(res, 404, { message: 'unknown admin command' });
      log('admin', cmd);
      const counts = Object.fromEntries(Object.entries(backend.tables).map(([t, m]) => [t, { rows: m.size, live: [...m.values()].filter((r) => !r.deleted_at).length }]));
      return send(res, 200, { down, counts });
    }
    if (down) { log('DOWN: dropping', req.method, path); req.socket.destroy(); return; }
    if (path === '/functions/v1/calendar-feed') return await functionRoute(req, res, url);
    if (req.method === 'OPTIONS') return send(res, 204);
    if (req.headers.apikey !== ANON_KEY) return send(res, 401, { message: 'Invalid API key' });

    if (req.method === 'POST' && path === '/auth/v1/token') {
      const body = await readBody(req);
      const grant = url.searchParams.get('grant_type');
      if (grant === 'password') {
        const user = backend.authenticate(body?.email, body?.password);
        log('sign-in', user ? 'ok' : 'rejected');
        return user ? send(res, 200, issue(user)) : send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
      }
      if (grant === 'refresh_token') {
        const user = refresh.get(body?.refresh_token);
        log('refresh', user ? 'ok' : 'rejected');
        if (!user) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
        refresh.delete(body.refresh_token); // rotation
        return send(res, 200, issue(user));
      }
      return send(res, 400, { error: 'unsupported_grant_type' });
    }

    const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const a = access.get(bearer);
    const user = a && a.exp > Date.now() ? a.user : null;

    if (req.method === 'POST' && path === '/auth/v1/logout') {
      // scope=local ends only this session (this token); scope=global (the default) would end them all.
      const scope = url.searchParams.get('scope') ?? 'global';
      if (scope === 'global' && a) {
        for (const [k, v] of access) if (v.user.id === a.user.id) access.delete(k);
        for (const [k, v] of refresh) if (v.id === a.user.id) refresh.delete(k);
      } else access.delete(bearer);
      log('logout', scope);
      return send(res, 204);
    }

    const m = path.match(/^\/rest\/v1\/([a-z_]+)$/);
    if (m) {
      if (!user) { log('401', req.method, path); return send(res, 401, { message: 'JWT expired' }); }
      const table = m[1];
      if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
      if (table === 'calendar_feeds') return await feedRoute(req, res, url, user);
      if (req.method === 'GET') {
        const since = url.searchParams.get('synced_at')?.replace(/^gte\./, '');
        const limit = Number(url.searchParams.get('limit')) || Infinity;
        if (url.searchParams.has('offset')) return send(res, 400, { message: 'offset paging is not used' });
        let after;
        const or = url.searchParams.get('or');
        if (or) { // exactly the keyset filter js/supabase-lite.js sends
          const m = or.match(/^\(synced_at\.gt\."([^"]*)",and\(synced_at\.eq\."([^"]*)",id\.gt\."((?:[^"\\]|\\.)*)"\)\)$/);
          if (!m || m[1] !== m[2]) return send(res, 400, { message: 'unsupported or= filter' });
          after = { synced_at: m[1], id: m[3].replace(/\\(.)/g, '$1') };
        }
        let ids;
        const inList = url.searchParams.get('id');
        if (inList) {
          const m = inList.match(/^in\.\((.*)\)$/);
          if (!m) return send(res, 400, { message: 'unsupported id filter' });
          ids = [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1].replace(/\\(.)/g, '$1'));
        }
        const liveOnly = url.searchParams.get('deleted_at') === 'is.null';
        const rows = backend.select(user.id, table, { since, after, ids, liveOnly });
        const page = rows.slice(0, limit);
        log('GET', table, `since=${since ?? '-'}`, after ? 'next-page' : '', ids ? `ids=${ids.length}` : '', `rows=${page.length}`);
        const headers = (req.headers.prefer ?? '').includes('count=exact') ? { 'Content-Range': `${page.length ? `0-${page.length - 1}` : '*'}/${rows.length}` } : {};
        return send(res, 200, page, headers);
      }
      if (req.method === 'POST') {
        const rows = await readBody(req);
        const written = backend.upsert(user.id, table, Array.isArray(rows) ? rows : [rows]);
        log('UPSERT', table, `rows=${Array.isArray(rows) ? rows.length : 1}`, `written=${written.length}`);
        return (req.headers.prefer ?? '').includes('return=representation') ? send(res, 201, written) : send(res, 201);
      }
    }
    send(res, 404, { message: 'not found' });
  } catch (e) {
    send(res, e.status ?? 500, { message: e.status ? e.message : 'server error' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`fake supabase on http://127.0.0.1:${PORT} (anon key: ${ANON_KEY})`));
