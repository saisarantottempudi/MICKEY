// Connects handler.js to the project: reads its REST API as service_role (read-only, see "calendar function
// access" in supabase/schema.sql). Supabase gives the function its address and key; FEED_SERVICE_KEY is a spare
// the owner can add in the dashboard if that key is missing or refused. No value is ever in the repo.
import { handle, createLimiter } from './handler.js';

const PAGE = 1000;
const MAX_PAGES = 200;

/** Logs which step failed, never the token, the hash, the key or what the server said. */
function fail(step) {
  console.error(`calendar-feed: ${step}`);
  throw new Error(step);
}

async function read(table, filters) {
  const base = Deno.env.get('SUPABASE_URL') || fail('SUPABASE_URL is not set');
  const keys = [Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), Deno.env.get('FEED_SERVICE_KEY')].filter(Boolean);
  if (!keys.length) fail('neither SUPABASE_SERVICE_ROLE_KEY nor FEED_SERVICE_KEY is set, one is needed');
  let status = 'no answer';
  let rows = null;
  try {
    for (const key of keys) {
      const res = await fetch(`${base}/rest/v1/${table}?${new URLSearchParams(filters)}`, {
        headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' }, redirect: 'error',
      });
      status = `HTTP ${res.status}`;
      if (res.ok) rows = await res.json();
      if (res.status !== 401 && res.status !== 403) break; // only a refused key is worth trying the other
    }
  } catch { /* reported below, without the error: it may quote the address */ }
  return Array.isArray(rows) ? rows : fail(`could not read ${table} (${status})`);
}

/**
 * Every live row of a user, page by page until an empty one. A short page doesn't mean the end: the project
 * may be set to send fewer rows than asked for (its "Max rows" setting).
 */
async function readAll(table, userId) {
  const all = [];
  let last = null;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await read(table, {
      select: 'id,data,deleted_at', user_id: `eq.${userId}`, deleted_at: 'is.null', order: 'id.asc', limit: String(PAGE), ...(last === null ? {} : { id: `gt.${last}` }),
    });
    if (!page.length) return all;
    all.push(...page);
    last = page[page.length - 1].id;
  }
  return fail(`too many pages of ${table}`);
}

const allow = createLimiter({ max: 60, windowMs: 60000 });
const allowFeed = createLimiter({ max: 30, windowMs: 60000 });

Deno.serve((request) => handle(request, {
  allow,
  allowFeed,
  lookupFeed: async (hash) => (await read('calendar_feeds', { select: 'user_id,token_hash,include_notes', token_hash: `eq.${hash}`, limit: '1' }))[0] ?? null,
  loadTasks: async (userId) => {
    const [tasks, boards, spaces] = await Promise.all(['tasks', 'boards', 'spaces'].map((t) => readAll(t, userId)));
    return { tasks, boards, spaces };
  },
  now: () => new Date().toISOString(),
}));
