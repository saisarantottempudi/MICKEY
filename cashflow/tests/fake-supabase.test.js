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
  } finally {
    child.kill();
  }
});
