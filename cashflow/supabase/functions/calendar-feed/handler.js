// The private calendar link: GET ?t=<token> -> that user's dated to-dos as a calendar. Pure: the database
// is passed in, so tests/feed-handler.test.js runs this in Node. serve.js connects it to the project.
//
// The address is the only key, so: the token is hashed first and only the hash is looked up; every link
// that doesn't work (wrong, empty, malformed, revoked) gets the same answer; and no reply or log line ever
// holds the token, a database message or a stack.
import { buildIcs } from './ics.js';

const MAX_EVENTS = 2000;
const MAX_BYTES = 2_000_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url
const METHODS = 'GET, HEAD';

const reply = (status, body, headers) => new Response(body, {
  status, headers: { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...headers },
});
const plain = (status, body, headers) => reply(status, body, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Compares a stored hash with ours in the same time wherever they differ. hash is always 64 characters. */
function sameHash(stored, hash) {
  const s = typeof stored === 'string' ? stored : '';
  let diff = s.length ^ hash.length;
  for (let i = 0; i < hash.length; i++) diff |= (s.charCodeAt(i) || 0) ^ hash.charCodeAt(i);
  return diff === 0;
}

/** A database row as the app's record. The delete mark is a column of its own. */
const recordOf = (row) => ({ ...row.data, deletedAt: row.deleted_at ?? row.data?.deletedAt });
const byId = (rows) => new Map(rows.map(recordOf).map((rec) => [rec.id, rec]));

/**
 * allow(caller) -> false once a caller passes max requests in a window. Held in memory, so each running
 * copy of the function counts on its own: it slows a flood, it isn't an exact limit.
 */
export function createLimiter({ max, windowMs, now = Date.now, size = 1000 }) {
  const seen = new Map();
  return (caller) => {
    const t = now();
    let entry = seen.get(caller);
    if (!entry || t - entry.from >= windowMs) {
      seen.delete(caller); // re-added last, so the first key is always the oldest window
      if (seen.size >= size) seen.delete(seen.keys().next().value);
      entry = { from: t, count: 0 };
      seen.set(caller, entry);
    }
    entry.count += 1;
    return entry.count <= max;
  };
}

const tooMany = () => {
  console.warn('calendar-feed: too many requests');
  return plain(429, 'Too many requests.\n', { 'Retry-After': '60' });
};

/**
 * lookupFeed(hash) -> {user_id, token_hash, include_notes} or null; loadTasks(userId) -> {tasks, boards,
 * spaces}, that user's database rows; now() -> timestamp. Never throws.
 */
export async function handle(request, { lookupFeed, loadTasks, now, allow = () => true, allowFeed = () => true }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method not allowed.\n', { Allow: METHODS });
  const answer = (res) => (request.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res);
  try {
    const given = new URL(request.url).searchParams.getAll('t');
    const token = given.length === 1 ? given[0] : '';
    const hash = await sha256Hex(token); // before any look at the token, so all of them take the same path
    const feed = await lookupFeed(hash);
    const known = sameHash(feed?.token_hash, hash);
    if (!known || !TOKEN.test(token)) {
      // The address limit applies to failures only: it may be a proxy that many callers share (unverified),
      // and strangers must not be able to lock the owner out of a working link. Earlier entries are claims.
      if (!allow(request.headers.get('x-forwarded-for')?.split(',').pop().trim() || 'unknown')) return answer(tooMany());
      console.warn('calendar-feed: refused a link that does not work');
      return answer(plain(404, 'Not found.\n'));
    }
    if (!allowFeed(hash)) return answer(tooMany());
    const { tasks, boards, spaces } = await loadTasks(feed.user_id);
    const body = buildIcs({
      tasks: tasks.map(recordOf), boardsById: byId(boards), spacesById: byId(spaces), nowIso: now(),
      includeNotes: feed.include_notes === true, maxEvents: MAX_EVENTS, maxBytes: MAX_BYTES,
    });
    return answer(reply(200, body, { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300' }));
  } catch {
    return answer(plain(500, 'Something went wrong.\n')); // the error itself may quote data
  }
}
