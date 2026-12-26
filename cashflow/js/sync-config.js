// Decides whether sync is configured, and where it may send tokens. Pure: no DOM, no I/O.
//   resolveSyncConfig({url, anonKey}, {hostname, search}) ->
//     {ok: true, url, anonKey, local} | {ok: false, reason: 'unset' | 'invalid' | 'secret'}
// 'secret': the key is a service_role / sb_secret_ key, which must never be shipped: sync stays off.
// Only https://<project-ref>.supabase.co is accepted, so a mis-edited config can never send a session
// to an arbitrary host. For local testing against scripts/fake-supabase.mjs, a page served from
// localhost / 127.0.0.1 may use ?sync=http://127.0.0.1:PORT&key=test, but only while js/config.js is
// empty. It is ignored on any other hostname, so the deployed app can't be redirected by a link.

const LOCAL_HOSTS = ['localhost', '127.0.0.1'];
const PROJECT_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.supabase\.co$/;

function parse(text) {
  try { return new URL(String(text)); } catch { return null; }
}
// Only an origin: no credentials, path, query or fragment.
const bareOrigin = (raw, u) => !u.username && !u.password && !u.search && !u.hash && u.pathname === '/'
  && !/[?#]/.test(String(raw).replace(/\/$/, ''));

export function isSupabaseProjectUrl(text) {
  const u = parse(text);
  return !!u && u.protocol === 'https:' && !u.port && PROJECT_HOST.test(u.hostname) && bareOrigin(text, u);
}

function decodeJwtPayload(part) {
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
  } catch { return null; }
}

/**
 * True for a key that must never be in the app (or the public repo): a legacy service_role JWT or a new
 * style secret key (sb_secret_...). Either bypasses Row Level Security and gives full database access.
 */
export function isSecretKey(key) {
  const k = String(key ?? '').trim();
  if (k.startsWith('sb_secret_')) return true;
  const parts = k.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1]) return false;
  const payload = decodeJwtPayload(parts[1]);
  return !!payload && typeof payload === 'object' && payload.role === 'service_role';
}

/** The fake server for local testing. The app itself only ever gets such an address on localhost (below). */
export function isLocalServer(text) {
  const u = parse(text);
  return !!u && (u.protocol === 'http:' || u.protocol === 'https:') && LOCAL_HOSTS.includes(u.hostname) && bareOrigin(text, u);
}

export function resolveSyncConfig({ url, anonKey } = {}, loc = {}) {
  // The override is for local testing of an unconfigured checkout only: once a real project is
  // configured, a URL can never switch the app to another backend (or reuse a session across them).
  const configured = !!(url || anonKey);
  if (!configured && LOCAL_HOSTS.includes(loc.hostname)) {
    const p = new URLSearchParams(loc.search ?? '');
    const override = p.get('sync');
    if (override) {
      const key = p.get('key') ?? '';
      if (isSecretKey(key)) return { ok: false, reason: 'secret' };
      return isLocalServer(override) && key ? { ok: true, url: new URL(override).origin, anonKey: key, local: true } : { ok: false, reason: 'invalid' };
    }
  }
  if (!url && !anonKey) return { ok: false, reason: 'unset' };
  if (isSecretKey(anonKey)) return { ok: false, reason: 'secret' };
  if (!isSupabaseProjectUrl(url) || typeof anonKey !== 'string' || !anonKey.trim()) return { ok: false, reason: 'invalid' };
  return { ok: true, url: new URL(url).origin, anonKey: anonKey.trim(), local: false };
}

/** The owner's one-time setup, shown in Settings > Sync (same steps as the top of supabase/schema.sql). */
export const SETUP_STEPS = Object.freeze([
  'Create a free project at supabase.com.',
  'In the project, open SQL Editor, paste the whole of supabase/schema.sql from the MICKEY repository and run it (11 tables). Running it again after an update is safe: it only adds what is missing.',
  'Authentication → Users → Add user: create your user with your email and a strong password (auto-confirm it).',
  'Authentication → Sign In / Providers (or Settings): turn OFF “Allow new users to sign up”.',
  'Project Settings → API: copy the Project URL and the anon public key (newer dashboards: the publishable key) into js/config.js. Never the service_role or secret key. Editing just that file is enough, even in the GitHub web editor; commit, then wait for the GitHub Pages deploy to finish.',
  'Come back here and sign in with the email and password from step 3 on each device.',
]);
