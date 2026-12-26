// The local fake sync server (scripts/fake-supabase.mjs) must serve every table the app syncs,
// including names with an underscore (habit_logs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FAKE_TABLES } from '../scripts/fake-backend.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/fake-supabase.mjs', import.meta.url));

function startServer(port) {
  const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes('fake supabase on')) resolve(child); });
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`exited ${code}`)));
  });
}

test('fake supabase serves every synced table, underscores included', async () => {
  const port = 40000 + Math.floor(Math.random() * 20000);
  const child = await startServer(port);
  try {
    const base = `http://127.0.0.1:${port}`;
    const auth = await fetch(`${base}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: 'test', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'tester@example.test', password: 'fake-pass-123' }),
    }).then((r) => r.json());
    for (const table of FAKE_TABLES) {
      const r = await fetch(`${base}/rest/v1/${table}?select=id`, { headers: { apikey: 'test', authorization: `Bearer ${auth.access_token}` } });
      assert.equal(r.status, 200, table);
    }

    // calendar_feeds: not a synced table; one row per user, read and written directly by the app.
    const feeds = (method, query = '', body, prefer = '') => fetch(`${base}/rest/v1/calendar_feeds${query}`, {
      method, headers: { apikey: 'test', authorization: `Bearer ${auth.access_token}`, 'content-type': 'application/json', prefer }, body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.text().then((x) => (x ? JSON.parse(x) : null)) }));
    const mine = `?user_id=eq.${auth.user.id}`;
    const merge = 'resolution=merge-duplicates,return=representation';
    assert.ok(!FAKE_TABLES.includes('calendar_feeds'));
    assert.equal((await fetch(`${base}/rest/v1/calendar_feeds`, { headers: { apikey: 'test' } })).status, 401, 'no anon access');
    assert.deepEqual(await feeds('GET'), { status: 200, body: [] });
    assert.equal((await feeds('POST', '', { include_notes: true })).status, 400, 'token_hash is required');
    assert.equal((await feeds('POST', '', { user_id: 'someone-else', token_hash: 'h' })).status, 403);
    const made = await feeds('POST', '?on_conflict=user_id', { token_hash: 'hash-1' }, merge);
    assert.equal(made.status, 201);
    assert.deepEqual([made.body[0].user_id, made.body[0].token_hash, made.body[0].include_notes], [auth.user.id, 'hash-1', false]);
    assert.equal((await feeds('POST', '', { token_hash: 'hash-2' })).status, 409, 'one row per user unless merging');
    await feeds('POST', '?on_conflict=user_id', { token_hash: 'hash-2' }, merge);
    assert.equal((await feeds('PATCH', mine, { include_notes: true })).status, 204);
    const now = (await feeds('GET')).body;
    assert.deepEqual(now.map((f) => [f.token_hash, f.include_notes]), [['hash-2', true]]);
    assert.equal((await feeds('DELETE')).status, 400, 'a delete needs a filter');
    assert.equal((await feeds('DELETE', mine)).status, 204);
    assert.deepEqual((await feeds('GET')).body, []);
  } finally {
    child.kill();
  }
});
