// The private calendar link (Settings > Calendar): its token, its address, and the calls that make,
// change and end it. The server side is supabase/functions/calendar-feed/.
//
// THE TOKEN IS THE KEY: whoever has the address can read the calendar. It is made here, only its SHA-256
// hash is sent to the project (table calendar_feeds), and the address is returned to the caller once.
// Nothing in this file stores or logs it, and neither may its callers. The table is not a synced one, so
// it is never in the outbox or a backup.
import { SyncError } from './supabase-lite.js';
import { isSupabaseProjectUrl, isLocalServer } from './sync-config.js';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const PATH = '/functions/v1/calendar-feed';

/** 32 random bytes as base64url: 43 characters. */
export function newFeedToken(crypto = globalThis.crypto) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** SHA-256 as 64 hex characters, as the function computes it. */
export async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The address to subscribe to. Throws TypeError (without the token) for anything but a Supabase project. */
export function feedUrl(projectUrl, token) {
  if (!isSupabaseProjectUrl(projectUrl) && !isLocalServer(projectUrl)) throw new TypeError('not a Supabase project address');
  if (typeof token !== 'string' || !TOKEN.test(token)) throw new TypeError('not a calendar token');
  const url = new URL(PATH, projectUrl);
  url.searchParams.set('t', token);
  return url.href;
}

/** The same address in the form that opens the device's calendar app. */
export function webcalUrl(url) {
  if (!/^https?:\/\//.test(url)) throw new TypeError('not a web address');
  return url.replace(/^https?:/, 'webcal:');
}

const MESSAGES = {
  schema: 'Your Supabase project doesn’t have the calendar table yet. Run supabase/schema.sql again in its SQL Editor, then try again.',
  network: 'Can’t reach your Supabase project. Check your connection and try again.',
  session: 'Your sign-in has expired. Sign in again under Sync, then come back here.',
  timeout: 'Your Supabase project didn’t answer in time. It may have gone through all the same: close this and look at the link before you try again.',
  stale: 'You signed in or out of sync in another tab. Reload the page, then try again.',
};
/** Text for a failed call, chosen by its code only: never what the server said. */
export const feedMessage = (e) => (e?.status === 409
  ? 'A calendar link already exists, perhaps made on another device. Close this and use Regenerate link if you want a new address.'
  : MESSAGES[e?.code] ?? 'Your Supabase project had a problem. Try again in a moment.');

const view = (row) => row && { includeNotes: row.include_notes === true, createdAt: row.created_at };

/**
 * The link of the signed-in user. client: js/supabase-lite.js; sync: js/sync.js; url: the project address.
 * Every call rejects with SyncError('session') while sync is off, signed out or waiting for the merge answer.
 */
export function createFeedLink({ client, sync, url }) {
  const userId = () => (sync.signedIn() ? client.session()?.userId ?? null : null);
  const as = async (fn) => {
    const uid = userId();
    if (!uid) throw new SyncError('session', 'You’re signed out of sync.');
    return fn({ uid });
  };
  async function make(save) {
    const token = newFeedToken();
    const address = feedUrl(url, token);
    const row = view(await save({ token_hash: await hashToken(token), created_at: new Date().toISOString() }));
    if (!row) throw new SyncError('server', 'The sync server sent an unexpected reply.');
    return { url: address, row };
  }
  return {
    /** The user whose link this is, or null when there can't be one now. */
    userId,
    /** {includeNotes, createdAt}, or null without a link. */
    status: () => as(async (who) => view(await client.feed.get(who))),
    /** Resolves {url, row}: the new address, and the link as the server saved it (as status()). Rejects with status 409 if there already is a link, so none is replaced unasked. */
    create: ({ includeNotes = false } = {}) => as((who) => make((row) => client.feed.insert({ ...row, include_notes: includeNotes === true }, who))),
    /** Resolves {url, row} with a new address; the old one stops working. The notes choice stays as the server has it. */
    regenerate: () => as((who) => make((row) => client.feed.replace(row, who))),
    /** Resolves the link as it is now, or null if it has been revoked. */
    setNotes: (on) => as(async (who) => view(await client.feed.patch({ include_notes: on === true }, who))),
    revoke: () => as((who) => client.feed.remove(who)),
  };
}
