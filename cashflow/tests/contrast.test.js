// WCAG contrast for the design tokens in both themes, including the tinted pairs the CSS builds
// with color-mix / soft tokens. Thresholds: 4.5 normal text, 3 for UI (focus ring, borders that matter).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/tokens.css', import.meta.url), 'utf8');

function block(selector) {
  const i = css.indexOf(selector);
  assert.ok(i >= 0, `no block ${selector}`);
  const open = css.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < css.length; j++) {
    if (css[j] === '{') depth++;
    if (css[j] === '}' && --depth === 0) return css.slice(open + 1, j);
  }
  throw new Error('unclosed');
}
function vars(body) {
  const out = {};
  for (const [, k, v] of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}
const parse = (v) => {
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4), 16), a: 1 };
  m = v.match(/^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: +m[4] / 100 };
  throw new Error(`unparsed colour ${v}`);
};
const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
const mix = (a, p, b) => ({ r: a.r * p + b.r * (1 - p), g: a.g * p + b.g * (1 - p), b: a.b * p + b.b * (1 - p), a: 1 }); // color-mix(in srgb, a p, b)
const lum = ({ r, g, b }) => {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (x, y) => { const [a, b] = [lum(x), lum(y)].sort((p, q) => q - p); return (a + 0.05) / (b + 0.05); };

const THEMES = {
  light: vars(block(':root {')),
  dark: vars(block('[data-theme="dark"] {')),
};

test('explicit theme blocks match the defaults (no drift between duplicated token sets)', () => {
  const lightExplicit = vars(block('[data-theme="light"] {'));
  const darkSystem = vars(block(':root:not([data-theme="light"]) {'));
  for (const [k, v] of Object.entries(lightExplicit)) assert.equal(v, THEMES.light[k], `light --${k}`);
  for (const [k, v] of Object.entries(darkSystem)) assert.equal(v, THEMES.dark[k], `dark --${k}`);
  assert.deepEqual(Object.keys(darkSystem).sort(), Object.keys(THEMES.dark).sort());
});

for (const [name, t] of Object.entries(THEMES)) {
  const c = (k) => parse(t[k]);
  const bg = c('bg'); const surface = c('surface'); const surface2 = c('surface-2');
  const check = (label, fg, back, min) => {
    const r = ratio(fg, back);
    assert.ok(r >= min, `${name}: ${label} = ${r.toFixed(2)} < ${min}`);
  };

  test(`${name}: body text, muted and links on every base surface (AA 4.5)`, () => {
    for (const [sn, s] of [['bg', bg], ['surface', surface], ['surface-2', surface2]]) {
      check(`text/${sn}`, c('text'), s, 4.5);
      check(`muted/${sn}`, c('muted'), s, 4.5);
      check(`accent/${sn}`, c('accent'), s, 4.5);
    }
    check('text/raised', c('text'), c('raised'), 4.5);
  });

  test(`${name}: status tones as text on bg and surface (AA 4.5)`, () => {
    for (const k of ['positive', 'warning', 'danger']) {
      check(`${k}/bg`, c(k), bg, 4.5);
      check(`${k}/surface`, c(k), surface, 4.5);
    }
  });

  test(`${name}: buttons, toast and focus ring`, () => {
    check('on-accent/accent (primary button)', c('on-accent'), c('accent'), 4.5);
    check('bg/text (toast)', bg, c('text'), 4.5);
    check('focus ring accent/bg (UI 3:1)', c('accent'), bg, 3);
    check('focus ring accent/surface (UI 3:1)', c('accent'), surface, 3);
  });

  test(`${name}: form-control boundaries are >= 3:1 against surface and bg (WCAG 1.4.11)`, () => {
    for (const [sn, s] of [['bg', bg], ['surface', surface]]) check(`field-border/${sn}`, c('field-border'), s, 3);
    // Selected segment / chip vs its unselected track: the raised pill must be distinguishable.
    check('selected segment (raised) vs track (surface-2) incl. field-border outline', c('field-border'), c('surface-2'), 3);
  });

  test(`${name}: lock screen (closed notebook cover)`, () => {
    for (const [bn, b] of [['cover', c('cover')], ['cover-key', c('cover-key')]]) {
      check(`on-cover/${bn}`, c('on-cover'), b, 4.5);
      check(`on-cover focus ring/${bn} (UI 3:1)`, c('on-cover'), b, 3);
    }
    check('cover-muted/cover (name, links)', c('cover-muted'), c('cover'), 4.5);
    check('cover-alert/cover (wrong PIN, wait)', c('cover-alert'), c('cover'), 4.5);
    check('cover-line/cover (empty dots, key outline, UI 3:1)', c('cover-line'), c('cover'), 3);
  });

  test(`${name}: tinted pills, tags and chips (AA 4.5)`, () => {
    const accentSoft = (base) => over(c('accent-soft'), base);
    const marigoldSoft = (base) => over(c('marigold-soft'), base);
    check('accent on accent-soft/bg (active nav)', c('accent'), accentSoft(bg), 4.5);
    check('accent on accent-soft/surface (chips, icons)', c('accent'), accentSoft(surface), 4.5);
    check('warning on marigold-soft/surface (due soon, stale rate)', c('warning'), marigoldSoft(surface), 4.5);
    check('warning on marigold-soft/bg (buffer banner)', c('warning'), marigoldSoft(bg), 4.5);
    check('text on marigold-soft/surface (verdict tight)', c('text'), marigoldSoft(surface), 4.5);
    check('danger on danger 10% tint (overdue pill)', c('danger'), mix(c('danger'), 0.10, surface), 4.5);
    check('positive on positive 12% tint (live rate)', c('positive'), mix(c('positive'), 0.12, surface), 4.5);
    check('positive on positive 14% tint (income icon)', c('positive'), mix(c('positive'), 0.14, surface), 4.5);
    check('text on positive 12% tint (verdict yes)', c('text'), mix(c('positive'), 0.12, surface), 4.5);
    check('text on danger 10% tint (verdict no)', c('text'), mix(c('danger'), 0.10, surface), 4.5);
    check('muted on hover row tint', c('muted'), mix(surface2, 0.55, surface), 4.5);
  });
}
