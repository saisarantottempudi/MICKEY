// WCAG contrast for the design tokens in both themes, including the tinted pairs the CSS builds
// with color-mix / soft tokens. Thresholds: 4.5 normal text, 3 for UI (focus ring, borders that matter).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TODO_COLORS } from '../js/todos.js';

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

/** Declarations of the first rule with exactly this selector (in css/todos-board.css unless told otherwise). */
const boardCss = readFileSync(new URL('../css/todos-board.css', import.meta.url), 'utf8');
const calendarCss = readFileSync(new URL('../css/calendar.css', import.meta.url), 'utf8');
function rule(selector, sheet = boardCss) {
  const at = sheet.search(new RegExp(`^${selector.replace(/[.:]/g, '\\$&')} \\{`, 'm'));
  assert.ok(at >= 0, `no rule ${selector}`);
  const body = sheet.slice(sheet.indexOf('{', at) + 1, sheet.indexOf('}', at));
  return Object.fromEntries(body.split(';').map((d) => d.replace(/\/\*[\s\S]*?\*\//g, '').split(/:\s*(.*)/s).map((x) => x.trim())).filter((d) => d[0]));
}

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
    check('on-hero/hero (the filled card)', c('on-hero'), c('hero'), 4.5);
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

  test(`${name}: every to-do colour: 4.5 on each surface and on its 14% tint over bg and surface; 3 (icons only) on the tint over surface-2`, () => {
    for (const k of TODO_COLORS) {
      const tone = c(`tone-${k}`);
      for (const [sn, s] of [['bg', bg], ['surface', surface], ['surface-2', surface2]]) {
        check(`tone-${k}/${sn}`, tone, s, 4.5);
        check(`tone-${k} on 14% tint/${sn}`, tone, mix(tone, 0.14, s), sn === 'surface-2' ? 3 : 4.5);
      }
    }
  });

  test(`${name}: every text pair on the to-dos screens, hovered rows included (AA 4.5)`, () => {
    // The demo tag's text token comes from the stylesheet, so a change there is checked here.
    const tag = readFileSync(new URL('../css/todos.css', import.meta.url), 'utf8').match(/\.demo-tag \{[^}]*?[\s;]color: var\(--([a-z-]+)\)/)[1];
    for (const [sn, s] of [['bg', bg], ['surface', surface], ['surface-2 (hover)', surface2]]) {
      for (const k of ['text', 'muted', 'accent', 'danger', 'warning']) check(`${k}/${sn}`, c(k), s, 4.5);
      check(`demo tag (${tag}) on marigold-soft/${sn}`, c(tag), over(c('marigold-soft'), s), 4.5);
    }
    for (const [sn, s] of [['bg', bg], ['surface', surface]]) for (const k of ['accent', 'muted']) check(`${k} on accent-soft/${sn} (current board, its count)`, c(k), over(c('accent-soft'), s), 4.5);
    check('text on marigold-soft/bg (demo note)', c('text'), over(c('marigold-soft'), bg), 4.5);
  });

  // Colours and tint strengths are read from the stylesheet, so changing one there is checked here.
  test(`${name}: board and table chips, and the drop line, as css/todos-board.css has them`, () => {
    const onSurface = (v, tone) => {
      const m = v.match(/^color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, var\(--([\w-]+)\)\)$/);
      if (m) return mix(pick(m[1], tone), m[2] / 100, pick(m[3], tone));
      return over(pick(v.match(/^var\(--([\w-]+)\)$/)[1], tone), surface);
    };
    const pick = (k, tone) => c(k === 'tone' ? `tone-${tone}` : k);
    const pair = (sel, tone) => [onSurface(rule(sel).color, tone), onSurface(rule(sel).background, tone)];
    check('overdue chip', ...pair('.due-chip.is-late'), 4.5);
    for (const k of TODO_COLORS) check(`label chip ${k}`, ...pair('.label-chip', k), 4.5);
    for (const [sn, s] of [['bg', bg], ['surface', surface], ['surface-2', surface2]]) check(`drop line/${sn} (UI 3:1)`, onSurface(rule('.drop-marker::before').background), s, 3);
    check('muted on the current pick', c('muted'), onSurface(rule('.pick.is-current').background), 4.5);
  });

  test(`${name}: calendar slips, days and marks, as css/calendar.css has them`, () => {
    const pick = (v) => {
      const m = v.match(/^color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, var\(--([\w-]+)\)\)$/);
      return m ? mix(c(m[1]), m[2] / 100, c(m[3])) : c(v.match(/var\(--([\w-]+)\)$/)[1]);
    };
    const get = (sel, key) => { const v = rule(sel, calendarCss)[key]; assert.ok(v, `${sel} has ${key}`); return pick(v); };
    const slips = { plain: get('.task-open.cal-chip', 'background'), late: get('.task-open.cal-chip.is-late', 'background') };
    // The title's own colour if a rule gives one, most specific first, else what it inherits from the slip.
    const title = [['.cal-chip .task-title', calendarCss], ['.task-title', boardCss], ['.task-open.cal-chip', calendarCss], ['.task-open', boardCss]].map(([sel, sheet]) => rule(sel, sheet).color).find(Boolean) ?? 'var(--text)';
    for (const [sn, s] of Object.entries(slips)) {
      check(`title on a ${sn} slip`, title === 'inherit' ? c('text') : pick(title), s, 4.5);
      check(`time on a ${sn} slip`, get('.cal-when', 'color'), s, 4.5);
    }
    check('“Overdue” on its slip', get('.task-open.is-late .cal-flag', 'color'), slips.late, 4.5);
    check('done title on its slip', get('.cal .is-done .task-title, .cal-sheet .is-done .task-title', 'color'), slips.plain, 4.5);
    check('today', get('.is-today .cal-num', 'color'), get('.is-today .cal-num', 'background'), 4.5);
    check('the warning in the file sheet', get('.cal-file .cal-warn', 'color'), surface, 4.5);
    check('the warning beside Include notes', get('.cal-link-notes .cal-warn', 'color'), surface, 4.5);
    for (const [sn, s] of [['bg', bg], ['surface', surface], ['surface-2 (hover)', surface2]]) {
      for (const sel of ['.cal-num', '.is-outside .cal-num', '.cal-more', '.cal-heads', '.cal-word', '.task-open.is-late .cal-flag']) check(`${sel}/${sn}`, get(sel, 'color'), s, 4.5);
    }
  });
}
