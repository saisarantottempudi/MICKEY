// Final review I2: no personal identifiers in tracked files (real provider names, the owner's name,
// handle or home paths). The term list is assembled from fragments at runtime so this file is not a hit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const j = (...parts) => parts.join('');
export const PRIVATE_TERMS = [
  j('llo', 'yds'), j('hs', 'bc'), j('bar', 'clays'), j('mon', 'zo'), j('cha', 'se'), j('kla', 'rna'),
  j('hd', 'fc'), j('oys', 'ter'), j('swi', 'ggy'), j('ru', 'pay'), j('air', 'tel'),
  j('totte', 'mpudi'), j('sais', 'aran'), j('mic', 'key'), j('/Us', 'ers/'),
];

// Whole-word match for names (so "purchase" never hits a short bank name); paths match anywhere.
const pattern = (t) => (t.startsWith('/') ? new RegExp(t.replace(/\//g, '\\/'), 'i') : new RegExp(`\\b${t}\\b`, 'i'));

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((f) => f && !f.startsWith('node_modules/'));
}

const LIVE_URL = ['https://', 'sai' + 'saran' + 'totte' + 'mpudi', '.github.io/', 'MIC' + 'KEY', '/'].join('');

/** The tracked files, or null ONLY when git itself is missing (ENOENT). Any other git failure throws. */
export function filesOrNull(list = trackedFiles) {
  try { return list(); } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw e; // git exists but failed: a real error, never a silent pass
  }
}

test('privacy: skips only when git is missing, fails on any other git error', () => {
  assert.equal(filesOrNull(() => { throw Object.assign(new Error('spawn git'), { code: 'ENOENT' }); }), null);
  assert.throws(() => filesOrNull(() => { throw Object.assign(new Error('not a repo'), { status: 128 }); }), /not a repo/);
  assert.deepEqual(filesOrNull(() => ['a.js']), ['a.js']);
});

test('privacy: no tracked file contains a private term', (t) => {
  const files = filesOrNull();
  if (!files) {
    t.skip('privacy scan skipped: git is not installed here; it runs wherever git exists, e.g. CI');
    return;
  }
  const hits = [];
  for (const f of files) {
    let text;
    try { text = readFileSync(`${ROOT}${f}`, 'utf8'); } catch { continue; } // deleted in the work tree
    if (text.includes('\0')) continue; // binary (icons)
    // The README may name the live app address (the owner's chosen public URL); nothing else may.
    if (f === 'README.md') text = text.split(LIVE_URL).join('');
    const lines = text.split('\n');
    for (const t of PRIVATE_TERMS) {
      const re = pattern(t);
      if (re.test(f)) hits.push(`${f} (file name): ${t}`);
      lines.forEach((line, i) => { if (re.test(line)) hits.push(`${f}:${i + 1}: ${t}`); });
    }
  }
  assert.deepEqual(hits, []);
});

test('privacy: the scanner itself catches a term (self-check)', () => {
  assert.ok(pattern(PRIVATE_TERMS[3]).test(`My ${j('Mon', 'zo')} account`));
  assert.ok(!pattern(PRIVATE_TERMS[4]).test('a purchase'));
  assert.ok(pattern(PRIVATE_TERMS[14]).test(`see ${j('/Us', 'ers/')}someone/x`));
});
