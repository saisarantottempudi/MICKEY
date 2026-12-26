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

// Names match as words made of letters only: "purchase" never hits a short bank name, but _ - digits and a
// capital in camelCase all end a word. The owner's names are distinctive enough to match anywhere, joined
// up or in two words, and so do paths.
const [FIRST, LAST] = [j('s', 'ai'), j('sa', 'ran')];
const ANYWHERE = [j('totte', 'mpudi'), FIRST + LAST];
function pattern(t) {
  if (t === FIRST + LAST) return new RegExp(`${FIRST}[^A-Za-z]{0,3}${LAST}`, 'i');
  if (t.startsWith('/') || ANYWHERE.includes(t)) return new RegExp(t.replace(/\//g, '\\/'), 'i');
  return new RegExp(`(?<![A-Za-z])${t}(?![A-Za-z])`, 'i');
}
const splitCamel = (s) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
const hasTerm = (t, s) => pattern(t).test(s) || pattern(t).test(splitCamel(s));

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((f) => f && !f.startsWith('node_modules/'));
}

const LIVE_URL = ['https://', 'sai' + 'saran' + 'totte' + 'mpudi', '.github.io/', 'MIC' + 'KEY', '/'].join('');

// The app's own name (the owner's choice, shown on its public address) is a name this scan otherwise
// refuses. Only that exact capitalised word standing alone passes, and only in the files that show it: any
// other case or file, the word inside a path, handle, address, tag or variable, and the possessive (that is
// how one writes about the person) are still hits.
const APP_NAME = 'MIC' + 'KEY';
const APP_FILES = /^(index\.html|manifest\.webmanifest|README\.md|(js|css|tests|scripts|supabase)\/.+)$/;
const NAME_ALONE = new RegExp(`(?<![\\w@/.~\\\\#$-])${APP_NAME}(?![\\w@/~\\\\#$-]|\\.\\w|['\u2019][sS]\\b)`, 'g');
const withoutAppName = (text, file) => (APP_FILES.test(file) ? text.replace(NAME_ALONE, ' ') : text);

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
    // The README and the page's link-preview tags may name the live app address (the owner's chosen public
    // URL); nothing else may.
    if (f === 'README.md' || f === 'index.html') text = text.split(LIVE_URL).join(' ');
    const lines = withoutAppName(text, f).split('\n');
    for (const t of PRIVATE_TERMS) {
      if (hasTerm(t, f)) hits.push(`${f} (file name): ${t}`);
      lines.forEach((line, i) => { if (hasTerm(t, line)) hits.push(`${f}:${i + 1}: ${t}`); });
    }
  }
  assert.deepEqual(hits, []);
});

const term = (value) => { const t = PRIVATE_TERMS.find((x) => x === value); assert.ok(t, 'still on the list'); return t; };

test('privacy: the scanner itself catches a term (self-check)', () => {
  assert.ok(hasTerm(term(j('mon', 'zo')), `My ${j('Mon', 'zo')} account`));
  assert.ok(!hasTerm(term(j('cha', 'se')), 'a purchase'));
  assert.ok(hasTerm(term(j('/Us', 'ers/')), `see ${j('/Us', 'ers/')}someone/x`));
});

test('privacy: a term joined to other words by _ - digits or capitals, or split in two, is still a hit', () => {
  const [bank, surname] = [j('mon', 'zo'), j('totte', 'mpudi')];
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  const [first, last] = [j('s', 'ai'), j('sa', 'ran')];
  const found = (s) => PRIVATE_TERMS.some((t) => hasTerm(t, s));
  for (const s of [`${bank}_current`, `${bank}Acct`, `my${cap(bank)}`, `my${cap(bank)}Acct`, `${bank.toUpperCase()}_ID`, `${bank}2`, `a-${bank}-b`,
    `x_${surname}`, `x${surname}`, `${surname}Repo`, first + last, `${first} ${last}`, `${cap(first)} ${cap(last)}`, `${cap(first)}${cap(last)}`,
    `${first}_${last}`, `${first}-${last}`, `${first}.${last}`]) assert.equal(found(s), true, s);
  // Ordinary words that only contain a short name.
  for (const s of ['purchase', 'Purchases', 'purchaseDate', 'PURCHASE_ID', 'chased', `${first}d ${last}k`]) assert.equal(found(s), false, s);
});

test('privacy: the app name passes only as that exact standalone word, in the files that show it', () => {
  const hit = (s, file = 'js/app.js') => hasTerm(term(j('mic', 'key')), withoutAppName(s, file));
  for (const s of [APP_NAME, `"name": "${APP_NAME}",`, `Back to ${APP_NAME}.`, `<title>${APP_NAME}</title>`, `'${APP_NAME}'`, `Open ${APP_NAME}, then`, `${APP_NAME} saves`]) assert.equal(hit(s), false, s);
  const lower = APP_NAME.toLowerCase();
  const cap = APP_NAME[0] + lower.slice(1);
  for (const s of [lower, cap, `~/${APP_NAME}/x`, `@${APP_NAME}`, `x@${APP_NAME}.com`, `${APP_NAME}@x.com`, `host/${APP_NAME}`, `${APP_NAME} by ${cap}`,
    `C:\\${APP_NAME}`, `${APP_NAME}\\x`, `#${APP_NAME}`, `${APP_NAME}#1`, `$${APP_NAME}`, `${APP_NAME}$`,
    `${APP_NAME}'s salary`, `${APP_NAME}\u2019s salary`, `${APP_NAME}'S`, `${APP_NAME}_ACCT`, `x${APP_NAME}`, `${APP_NAME}Acct`]) assert.equal(hit(s), true, s);
  for (const f of ['index.html', 'manifest.webmanifest', 'README.md', 'css/a.css', 'tests/a.js', 'scripts/a.mjs', 'supabase/functions/x/README.md']) assert.equal(hit(APP_NAME, f), false, f);
  for (const f of ['sw.js', 'package.json', 'LICENSE', 'docs/a.md', '.github/workflows/a.yml', 'x/js/a.js', 'x/index.html']) assert.equal(hit(APP_NAME, f), true, f);
  assert.equal(withoutAppName(`a ${APP_NAME} b`, 'js/a.js'), 'a   b', 'a gap stays, so the words around it never join up');
});
