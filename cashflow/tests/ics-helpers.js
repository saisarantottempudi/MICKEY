// A strict little iCalendar reader for the tests (not a test file itself). It refuses anything RFC 5545
// does not allow in the files we write, and returns the components: {name, props: [{name, params, value}], kids}.
import assert from 'node:assert/strict';

const bytes = (s) => new TextEncoder().encode(s);
export const octets = (s) => bytes(s).length;

/** Physical lines -> logical ones, checking line ends, length and that every line is whole UTF-8 by itself. */
export function unfold(text) {
  assert.ok(text.endsWith('\r\n'), 'ends with CRLF');
  assert.doesNotMatch(text.replaceAll('\r\n', ''), /[\r\n]/, 'no bare CR or LF');
  assert.ok(text.isWellFormed?.() ?? true, 'no lone surrogates');
  const out = [];
  for (const line of text.slice(0, -2).split('\r\n')) {
    assert.ok(octets(line) <= 75, `line of ${octets(line)} octets`);
    assert.ok(line.isWellFormed?.() ?? true, 'a character is split between two lines');
    assert.notEqual(line, '', 'no empty line');
    if (line[0] === ' ') { assert.ok(out.length, 'starts with a continuation'); out[out.length - 1] += line.slice(1); } else out.push(line);
  }
  return out;
}

export function parseIcs(text) {
  const root = { name: null, props: [], kids: [] };
  const stack = [root];
  for (const line of unfold(text)) {
    assert.doesNotMatch(line, /[\x00-\x08\x0a-\x1f\x7f]/, 'no control characters');
    const m = line.match(/^([A-Z][A-Z0-9-]*)((?:;[A-Z-]+=[^:;,"]+)*):(.*)$/s);
    assert.ok(m, `not a property: ${line.slice(0, 60)}`);
    const [, name, params, value] = m;
    if (name === 'BEGIN') { const c = { name: value, props: [], kids: [] }; stack.at(-1).kids.push(c); stack.push(c); continue; }
    if (name === 'END') { assert.equal(stack.pop().name, value, 'END matches BEGIN'); continue; }
    stack.at(-1).props.push({ name, params: Object.fromEntries(params.split(';').filter(Boolean).map((p) => p.split('='))), value });
  }
  assert.equal(stack.length, 1, 'every component is closed');
  assert.equal(root.props.length, 0);
  assert.deepEqual(root.kids.map((k) => k.name), ['VCALENDAR'], 'one calendar and nothing else');
  return root.kids[0];
}

/** TEXT value -> plain text. Refuses an unescaped ; or , and an unknown escape. */
export function unescapeText(v) {
  assert.match(v, /^(?:[^\\;,]|\\[\\;,nN])*$/s, 'TEXT is escaped');
  return v.replace(/\\(.)/gs, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

export const prop = (c, name) => {
  const all = c.props.filter((p) => p.name === name);
  assert.ok(all.length <= 1, `${name} appears once`);
  return all[0]?.value;
};
export const textOf = (c, name) => unescapeText(prop(c, name));
