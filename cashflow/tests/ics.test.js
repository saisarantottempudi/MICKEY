// The calendar file: js/ics.js, read back with a strict parser (ics-helpers.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIcs, effectiveDoneAt, feedTasks } from '../js/ics.js';
import * as todos from '../js/todos.js';
import { parseIcs, unfold, prop, textOf } from './ics-helpers.js';

const NOW = '2026-05-20T10:15:30.000Z';
const space = { id: 's1', name: 'Garden', order: 'V' };
const board = { id: 'b1', spaceId: 's1', name: 'Plan', order: 'V', labels: [], columns: todos.DEFAULT_COLUMNS() };
let n = 0;
const task = (o = {}) => ({ id: `t${++n}`, boardId: 'b1', columnId: 'todo', title: 'Dig', notes: '', priority: 'none', due: '2026-05-20', labelIds: [], checklist: [], order: 'V', updatedAt: NOW, ...o });
const build = (tasks, over = {}) => buildIcs({ tasks, boardsById: { b1: board }, spacesById: { s1: space }, nowIso: NOW, includeNotes: false, ...over });
const events = (tasks, over) => parseIcs(build(tasks, over)).kids;
const one = (o, over) => { const all = events([task(o)], over); assert.equal(all.length, 1); return all[0]; };
const start = (e, name = 'DTSTART') => { const p = e.props.find((x) => x.name === name); return [p.params, p.value]; };

test('an empty list is still a valid calendar with every header, once', () => {
  const cal = parseIcs(build([]));
  assert.deepEqual(cal.kids, []);
  assert.deepEqual(cal.props.map((p) => [p.name, p.params, p.value]), [
    ['VERSION', {}, '2.0'],
    ['PRODID', {}, '-//To-dos//Calendar feed 1.0//EN'],
    ['CALSCALE', {}, 'GREGORIAN'],
    ['X-WR-CALNAME', {}, 'MICKEY To-dos'],
    ['REFRESH-INTERVAL', { VALUE: 'DURATION' }, 'PT15M'],
    ['X-PUBLISHED-TTL', {}, 'PT15M'],
  ]);
});

test('no time: an all-day event that ends the next day', () => {
  const e = one({ id: 'abc', title: 'Dig the beds', priority: 'high' });
  assert.deepEqual(e.props.map((p) => p.name), ['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'DESCRIPTION', 'STATUS']);
  assert.equal(prop(e, 'UID'), 'abc@todos.local');
  assert.equal(prop(e, 'DTSTAMP'), '20260520T101530Z');
  assert.deepEqual(start(e), [{ VALUE: 'DATE' }, '20260520']);
  assert.deepEqual(start(e, 'DTEND'), [{ VALUE: 'DATE' }, '20260521']);
  assert.equal(prop(e, 'SUMMARY'), 'Dig the beds');
  assert.equal(textOf(e, 'DESCRIPTION'), 'Garden / Plan · High priority');
  assert.equal(prop(e, 'STATUS'), 'CONFIRMED');
});

test('the next day is right at month ends, year ends and leap days', () => {
  for (const [due, next] of [['2026-05-31', '20260601'], ['2026-12-31', '20270101'], ['2028-02-28', '20280229'], ['2028-02-29', '20280301'], ['2027-02-28', '20270301'], ['2026-03-29', '20260330'], ['2026-10-25', '20261026']]) {
    assert.equal(prop(one({ due }), 'DTEND'), next, due);
  }
});

test('with a time: floating local time for 30 minutes, over midnight too', () => {
  const e = one({ dueTime: '18:05' });
  assert.deepEqual([start(e), start(e, 'DTEND')], [[{}, '20260520T180500'], [{}, '20260520T183500']]);
  const late = one({ due: '2026-12-31', dueTime: '23:45' });
  assert.deepEqual([prop(late, 'DTSTART'), prop(late, 'DTEND')], ['20261231T234500', '20270101T001500']);
  assert.doesNotMatch(build([task({ dueTime: '18:05' })]), /TZID|VTIMEZONE|DTSTART[^\r]*Z\r/);
});

test('the last day a date can say has no DTEND rather than a five-digit year', () => {
  assert.deepEqual([prop(one({ due: '9999-12-31' }), 'DTSTART'), prop(one({ due: '9999-12-31' }), 'DTEND')], ['99991231', undefined]);
});

test('done tasks stay for 7 days, marked in the title', () => {
  const at = (doneAt, over) => events([task({ columnId: 'done', doneAt })], over).map((e) => prop(e, 'SUMMARY'));
  assert.deepEqual(at('2026-05-19T10:00:00.000Z'), ['✓ Dig']);
  assert.deepEqual(at('2026-05-13T10:15:30.000Z'), ['✓ Dig'], 'exactly 7 days');
  assert.deepEqual(at('2026-05-13T10:15:29.000Z'), [], 'a second more');
  assert.deepEqual(at('2026-05-19T10:00:00.000Z', { doneDays: 0 }), []);
  assert.deepEqual(at('2026-05-01T10:00:00.000Z', { doneDays: 30 }), ['✓ Dig']);
  assert.deepEqual(at('2026-05-20T11:00:00.000Z'), ['✓ Dig'], 'another device’s clock runs ahead');
  assert.deepEqual(at('soon'), [], 'no telling when');
  assert.equal(prop(one({ columnId: 'done', doneAt: NOW }), 'STATUS'), 'CONFIRMED');
});

test('raw records: the column says whether a task is done, doneAt only when', () => {
  const old = '2026-01-01T00:00:00.000Z';
  assert.equal(prop(one({ columnId: 'todo', doneAt: old }), 'SUMMARY'), 'Dig', 'a stale doneAt does not hide or tick an open task');
  assert.equal(prop(one({ columnId: 'done' }), 'SUMMARY'), '✓ Dig', 'no doneAt: the last change');
  assert.deepEqual(events([task({ columnId: 'done', updatedAt: old })]), []);
  assert.equal(prop(one({ columnId: 'gone', doneAt: old }), 'SUMMARY'), 'Dig', 'an unknown column is the first one');
});

test('effectiveDoneAt is the same rule as js/todos.js', () => {
  const doneFirst = { ...board, columns: [{ id: 'a', name: 'A', done: true }, { id: 'b', name: 'B', done: false }] };
  const later = '2026-05-19T00:00:00.000Z';
  const seen = new Set();
  for (const [name, b] of Object.entries({ board, doneFirst })) {
    for (const columnId of ['todo', 'doing', 'done', 'a', 'b', 'deleted-column', undefined, null]) {
      for (const doneAt of [undefined, null, later]) {
        const t = task({ columnId, doneAt });
        const got = effectiveDoneAt(b, t);
        assert.equal(got, todos.effectiveDoneAt(b, t), `${name} ${columnId} ${doneAt}`);
        seen.add(got);
      }
    }
  }
  assert.deepEqual(seen, new Set([null, later, NOW]), 'the table covers every answer');
});

test('left out: no date, deleted, demo, and anything whose board or space is not in use', () => {
  const b = (id, over) => [id, { ...board, id, ...over }];
  const boardsById = new Map([b('b1'), b('arch', { archived: true }), b('del', { deletedAt: NOW }), b('demo', { isDemo: true }), b('s-arch', { spaceId: 'arch' }), b('s-del', { spaceId: 'del' }), b('s-gone', { spaceId: 'nope' }), b('s-demo', { spaceId: 'demo' }), b('bare', { columns: undefined })]);
  const spacesById = new Map([['s1', space], ['arch', { ...space, archived: true }], ['del', { ...space, deletedAt: NOW }], ['demo', { ...space, isDemo: true }]]);
  const out = [task({ due: undefined }), task({ due: null }), task({ deletedAt: NOW }), task({ isDemo: true }), task({ boardId: 'missing' }),
    ...['arch', 'del', 'demo', 's-arch', 's-del', 's-gone', 's-demo', 'bare'].map((boardId) => task({ boardId }))];
  const keep = task();
  assert.deepEqual(events([...out, keep], { boardsById, spacesById }).map((e) => prop(e, 'UID')), [`${keep.id}@todos.local`]);
  assert.deepEqual(feedTasks({ tasks: [...out, keep], boardsById, spacesById, nowIso: NOW }), [keep]);
  assert.deepEqual(events([task({ boardId: 'constructor' }), task({ boardId: '__proto__' })]), [], 'plain-object lookups see own keys only');
});

test('a database row’s own deleted_at counts too, for tasks, boards and spaces', () => {
  const gone = { deleted_at: NOW };
  assert.deepEqual(events([task(gone)]), []);
  assert.deepEqual(events([task()], { boardsById: { b1: { ...board, ...gone } } }), []);
  assert.deepEqual(events([task()], { spacesById: { s1: { ...space, ...gone } } }), []);
  assert.equal(events([task({ deleted_at: null })]).length, 1);
});

test('unusable values never reach the file', () => {
  for (const due of ['2026-02-30', '2026-5-1', '2026-05-20\r\nX-A:1', 20260520, '0000-01-01x']) assert.deepEqual(events([task({ due })]), [], String(due));
  for (const id of ['a\r\nSUMMARY:x', 'a b', '', 7, 'x'.repeat(101), undefined]) assert.deepEqual(events([task({ id })]), [], String(id));
  for (const dueTime of ['25:00', '9:00', '10:00\r\nX-A:1', 5]) assert.deepEqual(start(one({ dueTime })), [{ VALUE: 'DATE' }, '20260520'], 'a bad time makes it all-day');
  assert.equal(textOf(one({ priority: 'x\r\nX-A:1' }), 'DESCRIPTION'), 'Garden / Plan · No priority');
  assert.equal(prop(one({ title: undefined }), 'SUMMARY'), 'Untitled task');
  assert.deepEqual(events([null, 5, 'x', undefined]), []);
  assert.throws(() => build([], { nowIso: 'today' }), RangeError);
});

test('UIDs are unique, and a doubled record is written once', () => {
  const t = task();
  const uids = events([t, { ...t }, task(), task()]).map((e) => prop(e, 'UID'));
  assert.equal(uids.length, 3);
  assert.equal(new Set(uids).size, 3);
});

test('notes only when asked for, and only for exactly true', () => {
  const notes = 'Line one\nline; two, \\ three';
  assert.doesNotMatch(build([task({ notes })]), /Line one/);
  assert.doesNotMatch(build([task({ notes })], { includeNotes: undefined }), /Line one/);
  assert.doesNotMatch(build([task({ notes })], { includeNotes: 'false' }), /Line one/);
  assert.equal(textOf(one({ notes }, { includeNotes: true }), 'DESCRIPTION'), `Garden / Plan · No priority\n${notes}`);
  assert.equal(textOf(one({ notes: '' }, { includeNotes: true }), 'DESCRIPTION'), 'Garden / Plan · No priority');
});

const HOSTILE = {
  'line breaks': ['a\r\nb\nc\rd', 'a\nb\nc\nd'],
  'a new event': ['x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:evil', 'x\nEND:VEVENT\nBEGIN:VEVENT\nUID:evil'],
  'starts like one': ['BEGIN:VEVENT', 'BEGIN:VEVENT'],
  'ends the calendar': ['\nEND:VCALENDAR\n', '\nEND:VCALENDAR\n'],
  'a folded line': ['a\r\n ATTENDEE:mailto:x@example.test', 'a\n ATTENDEE:mailto:x@example.test'],
  'separators': ['a;b,c:d"e', 'a;b,c:d"e'],
  'backslashes': ['\\n \\; \\\\ \\', '\\n \\; \\\\ \\'],
  'unicode line breaks': ['a\u2028b\u2029c\u0085d\u000be\u000cf', 'a\nb\nc\nd\ne\nf'],
  'control characters': ['a\0b\u0007c\u001bd\u007fe\u009ff\tg', 'abcdef g'],
  'right to left': ['\u202e\u200fשלום\u202c', '\u202e\u200fשלום\u202c'],
  'half an emoji': ['a\ud83db', 'a\ufffdb'],
  'emoji': ['👩‍👩‍👧‍👦🏴‍☠️🇬🇧'.repeat(2), '👩‍👩‍👧‍👦🏴‍☠️🇬🇧'.repeat(2)],
};
test('hostile text stays text, wherever it is', () => {
  for (const [name, [raw, want]] of Object.entries(HOSTILE)) {
    const over = { includeNotes: true, boardsById: { b1: { ...board, name: raw } }, spacesById: { s1: { ...space, name: raw } } };
    const all = events([task({ title: raw, notes: raw }), task({ title: 'after' })], over);
    assert.equal(all.length, 2, name);
    for (const e of all) assert.deepEqual(e.props.map((p) => p.name), ['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'DESCRIPTION', 'STATUS'], name);
    assert.equal(textOf(all[0], 'SUMMARY'), want, name);
    assert.equal(textOf(all[0], 'DESCRIPTION'), `${want} / ${want} · No priority\n${want}`, name);
    assert.equal(textOf(all[1], 'SUMMARY'), 'after', name);
  }
});

test('very long text is cut, never in the middle of a character', () => {
  for (const pad of ['', 'x', 'xy']) { // so the cut falls on every part of the pair
    const long = pad + 'é😀'.repeat(5000);
    const e = one({ title: long, notes: long }, { includeNotes: true });
    const title = textOf(e, 'SUMMARY');
    assert.ok(title.length <= 200 && title.endsWith('…') && long.startsWith(title.slice(0, -1)), String(title.length));
    assert.ok(textOf(e, 'DESCRIPTION').length < 2100);
  }
  const full = 'n'.repeat(2000);
  assert.ok(textOf(one({ notes: full }, { includeNotes: true }), 'DESCRIPTION').endsWith(full), 'the longest note the app allows is whole');
});

test('folding: 75 octets at every offset, for 1 to 4 byte characters', () => {
  for (const ch of ['a', 'é', '€', '😀', ',']) {
    for (let pad = 0; pad < 8; pad++) {
      const title = 'x'.repeat(pad) + ch.repeat(90);
      const text = build([task({ title })]);
      assert.equal(textOf(parseIcs(text).kids[0], 'SUMMARY'), title);
      if (ch === 'a') assert.ok(text.split('\r\n').some((l) => l.length === 75), 'lines are filled');
    }
  }
  assert.equal(unfold(build([])).length, 8);
});

test('at most 5000 events: the oldest go first', () => {
  const day = (i) => new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10);
  const all = events(Array.from({ length: 5003 }, (_, i) => task({ due: day(i) })));
  assert.equal(all.length, 5000);
  assert.equal(prop(all[0], 'DTSTART'), day(3).replaceAll('-', ''));
  assert.equal(prop(all.at(-1), 'DTSTART'), day(5002).replaceAll('-', ''));
});

test('maxEvents and maxBytes: whole events only, the oldest dates go first, the same cut every time', () => {
  const tasks = Array.from({ length: 30 }, (_, i) => task({ id: `cap-${String(i).padStart(2, '0')}`, due: `2026-06-${String(1 + (i >> 1)).padStart(2, '0')}`, title: '€'.repeat(50) }));
  const ids = (over, list = tasks) => events(list, over).map((e) => prop(e, 'UID').slice(4, 6));
  assert.deepEqual(ids({ maxEvents: 3 }), ['27', '28', '29'], 'by date, then id');
  const size = (t) => Buffer.byteLength(t);
  const [none, all] = [size(build([])), size(build(tasks))];
  const each = (all - none) / 30;
  assert.deepEqual(ids({ maxBytes: none + each * 4 }), ['26', '27', '28', '29'], 'exactly four fit');
  assert.deepEqual(ids({ maxBytes: none + each * 4 - 1 }), ['27', '28', '29']);
  assert.deepEqual(ids({ maxBytes: 10 }), [], 'still a calendar');
  assert.equal(build([...tasks].reverse(), { maxBytes: none + each * 7 }), build(tasks, { maxBytes: none + each * 7 }));
  assert.equal(ids({}).length, 30, 'no byte limit unless asked');
});

test('the same tasks in any order give the same file, by date and time', () => {
  const tasks = [task({ due: '2026-06-01' }), task({ dueTime: '18:00' }), task({ dueTime: '09:00' }), task()];
  const text = build(tasks);
  assert.equal(build([...tasks].reverse()), text);
  assert.deepEqual(parseIcs(text).kids.map((e) => prop(e, 'DTSTART')), ['20260520', '20260520T090000', '20260520T180000', '20260601']);
});

test('one way: nobody is invited, nothing rings, and the module stands alone', () => {
  assert.doesNotMatch(build([task()], { includeNotes: true }), /METHOD|ATTENDEE|ORGANIZER|VALARM/);
  assert.doesNotMatch(readFileSync(new URL('../js/ics.js', import.meta.url), 'utf8'), /^\s*import\b|\bimport\(|\bexport\b[^\n]*\bfrom\b/m);
});

test('the calendar function has the same generator, byte for byte', () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url));
  assert.ok(read('js/ics.js').equals(read('supabase/functions/calendar-feed/ics.js')), 'js/ics.js changed: run node scripts/sync-ics.mjs');
});
