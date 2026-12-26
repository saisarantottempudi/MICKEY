// The calendar view of a board: month grid, week list, keys, day list and the calendar file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ev } from './fake-dom.js';
import { TODAY, settle, nameOf, all, $, byId, sheet, button, toastText, click, key, escape, type, field, submit, mount } from './todos-helpers.js';
import { parseIcs, prop, textOf } from './ics-helpers.js';

const { boardSession } = await import('../js/ui/task-filters.js');
const { openCalendarFileSheet } = await import('../js/ui/calendar-file.js');
const { saveIcs, ICS_NAME } = await import('../js/ics-export.js');

// ---- a window that can change width
let wide = true;
const watchers = new Set();
globalThis.matchMedia = (q) => (q.includes('min-width')
  ? { get matches() { return wide; }, addEventListener: (_t, fn) => watchers.add(fn) }
  : { matches: true });
const setWide = async (on) => { wide = on; for (const fn of watchers) fn(); await settle(); };
const open = async (titles, tasks = {}, { phone = false } = {}) => { wide = !phone; return mount(titles, { view: 'calendar', tasks }); };

const title = () => $('#cal-title')?.textContent;
const day = (d) => byId(`day-${d}`);
const chipsOn = (d) => all('.cal-chip', day(d));
const stops = () => all('[role="gridcell"]').filter((c) => c.getAttribute('tabindex') === '0').map((c) => c.getAttribute('data-date'));

// ---------------------------------------------------------------- month
test('month: a grid of weeks from Monday, with every task on its date', async () => {
  const { t } = await open(['A', 'B'], { A: { due: '2026-05-22', dueTime: '18:00' } });
  assert.equal(title(), 'May 2026');
  assert.equal(all('[role="grid"]').length, 1);
  assert.deepEqual(all('[role="columnheader"]').map((c) => $('.visually-hidden', c).textContent), ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
  assert.equal(all('[role="row"]').length, 6);
  assert.equal(all('[role="gridcell"]').length, 35);
  assert.equal(nameOf(day('2026-05-22')), 'Friday 22 May 2026, 1 task');
  assert.equal(day(TODAY)?.getAttribute('aria-current'), 'date');
  assert.deepEqual(chipsOn('2026-05-22').map((c) => [c.id, c.classList.contains('task-open'), c.textContent]), [[`open-${t.A.id}`, true, '18:00 A']]);
  assert.match($('.cal-undated').textContent, /Unscheduled.*B/s);
});

test('overdue and done are said in words, and done is not overdue', async () => {
  await open(['Late', 'Done'], { Late: { due: '2026-05-19' }, Done: { due: '2026-05-18', columnId: 'done' } });
  const [late] = chipsOn('2026-05-19'); const [done] = chipsOn('2026-05-18');
  assert.deepEqual([late?.textContent, late?.classList.contains('is-late')], ['Overdue Late', true]);
  assert.deepEqual([done?.textContent, done?.classList.contains('is-done'), done?.classList.contains('is-late')], ['Done Done', true, false]);
});

test('titles are plain text', async () => {
  await open(['<img src=x onerror=1>'], { '<img src=x onerror=1>': { due: TODAY } });
  assert.match(day(TODAY)?.textContent ?? '', /<img src=x onerror=1>/);
  assert.equal(all('img').length, 0);
});

test('Enter, Space or a tap on a day opens a new task for that date', async () => {
  const { task } = await open(['A']);
  await click(day('2026-05-28'));
  assert.equal(field('Date')?.value, '2026-05-28');
  type(field('Title'), 'From the calendar'); await submit();
  assert.equal(task('From the calendar').due, '2026-05-28');
  assert.equal(chipsOn('2026-05-28').length, 1);
  assert.equal(document.activeElement.id, 'day-2026-05-28', 'focus is back on the day');
  for (const k of ['Enter', ' ']) {
    day('2026-05-29').focus();
    assert.equal((await key(k)).defaultPrevented, true);
    assert.equal(field('Date')?.value, '2026-05-29');
    await escape();
  }
});

test('a tap or Enter on a task opens that task, not a new one', async () => {
  const { t } = await open(['A'], { A: { due: TODAY } });
  await click(byId(`open-${t.A.id}`));
  assert.equal(field('Title')?.value, 'A');
  assert.equal(all('.sheet').length, 1);
  await escape();
  byId(`open-${t.A.id}`).focus();
  assert.equal((await key('Enter')).defaultPrevented, false, 'left to the button');
  assert.equal(all('.sheet').length, 0);
});

test('keys: one tab stop that moves with the arrows, across months, with Page keys and Home and End', async () => {
  await open(['A', 'B'], { A: { due: '2026-05-21' }, B: { due: '2026-06-01' } });
  assert.deepEqual(stops(), [TODAY]);
  assert.equal(chipsOn('2026-05-21')[0].getAttribute('tabindex'), '-1', 'tasks of other days are not tab stops');
  const cell = day(TODAY);
  cell.focus();
  await key('ArrowRight');
  assert.equal(document.activeElement.id, 'day-2026-05-21');
  assert.deepEqual(stops(), ['2026-05-21']);
  assert.equal(chipsOn('2026-05-21')[0].getAttribute('tabindex'), '0', 'Tab goes on to this day’s tasks');
  assert.equal(day(TODAY), cell, 'the grid is not rebuilt within a month');
  await key('ArrowDown'); await key('ArrowDown');
  assert.deepEqual([title(), document.activeElement.id], ['June 2026', 'day-2026-06-04']);
  await key('PageUp');
  assert.deepEqual([title(), document.activeElement.id], ['May 2026', 'day-2026-05-04']);
  await key('PageDown'); await key('End');
  assert.deepEqual([document.activeElement.id, stops()], ['day-2026-06-07', ['2026-06-07']]);
  const e = ev('keydown', { key: 'ArrowLeft', altKey: true, bubbling: true });
  document.activeElement.dispatchEvent(e);
  assert.equal(e.defaultPrevented, false, 'Alt+Left is the browser’s Back');
});

test('previous, next and Today; the month survives a redraw and is kept in memory only', async () => {
  const { store, board } = await open(['A']);
  await click(button('Next month')); await click(button('Next month'));
  assert.equal(title(), 'July 2026');
  assert.equal(document.activeElement.id, 'cal-next', 'focus stays for the next press');
  await store.addTask({ boardId: board.id, title: 'From sync', due: '2026-07-09' }); await settle();
  assert.equal(title(), 'July 2026');
  assert.equal(chipsOn('2026-07-09').length, 1);
  assert.ok(boardSession(board.id).calDate);
  assert.doesNotMatch(JSON.stringify(store.state.boards), /calDate/);
  await click(button('Today'));
  assert.deepEqual([title(), stops()], ['May 2026', [TODAY]]);
  await click(button('Previous month'));
  assert.equal(title(), 'April 2026');
});

test('at the last month and week there is no further to go: the button is off, the keys stay put', async () => {
  const { LAST_DAY, FIRST_DAY } = await import('../js/ui/calendar-vm.js');
  for (const phone of [false, true]) for (const [edge, off, on] of [[LAST_DAY, 'cal-next', 'cal-prev'], [FIRST_DAY, 'cal-prev', 'cal-next']]) {
    const { board } = await open(['A'], {}, { phone });
    const session = boardSession(board.id);
    session.calDate = edge; session.refresh();
    assert.deepEqual([byId(off).disabled, byId(on).disabled], [true, false], `${edge} ${phone}`);
    if (!phone) {
      const at = title();
      day(edge).focus();
      await key(edge === LAST_DAY ? 'PageDown' : 'PageUp');
      assert.deepEqual([title(), document.activeElement.id], [at, `day-${edge}`]);
    }
    await click(byId(on)); await click(byId(off));
    assert.equal(byId(off).disabled, true);
    assert.equal(document.activeElement.id, 'cal-today', 'focus does not vanish with the button');
  }
});

test('a busy day shows two and “+k more”, which lists the day', async () => {
  const names = ['A', 'B', 'C', 'D'];
  const { t } = await open(names, Object.fromEntries(names.map((x) => [x, { due: TODAY }])));
  assert.equal(chipsOn(TODAY).length, 2);
  const more = byId(`more-${TODAY}`);
  assert.match(nameOf(more), /^\+2 more/);
  await click(more);
  assert.match(sheet().textContent, /Wednesday 20 May 2026/);
  assert.deepEqual(all('.cal-line', sheet()).map((e) => $('.task-title', e).textContent), names);
  await click(all('.cal-line', sheet())[3]);
  assert.equal(field('Title').value, 'D');
  assert.equal(all('.sheet').length, 1, 'the list has closed');
  await escape();
  assert.equal(document.activeElement.id, `day-${TODAY}`);
  await click(byId(`more-${TODAY}`)); await click(button('Add a task', sheet()));
  assert.equal(field('Date').value, TODAY);
  await escape();
  const ids = all('.task-open').map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes(`open-${t.A.id}`));
});

test('three tasks fit without “more”', async () => {
  await open(['A', 'B', 'C'], { A: { due: TODAY }, B: { due: TODAY }, C: { due: TODAY } });
  assert.equal(chipsOn(TODAY).length, 3);
  assert.equal(byId(`more-${TODAY}`), null);
});

test('filters and the count apply, and an empty result can be cleared', async () => {
  const { board } = await open(['A', 'B', 'C'], { A: { due: TODAY, priority: 'high' }, B: { due: TODAY } });
  const session = boardSession(board.id);
  session.filters = { ...session.filters, priority: ['high'] }; session.refresh();
  assert.equal(chipsOn(TODAY).length, 1);
  assert.equal($('.filter-count').textContent, '1 of 3 tasks');
  assert.equal($('.cal-undated'), null, 'C has no date and does not match');
  session.filters = { ...session.filters, priority: ['low'] }; session.refresh();
  assert.match($('.cal-none')?.textContent ?? '', /No tasks match the filters/);
  await click(button('Clear all filters'));
  assert.equal(chipsOn(TODAY).length, 2);
});

test('a long unscheduled list is cut, with a button for the rest', async () => {
  await open(Array.from({ length: 11 }, (_, i) => `T${i}`));
  assert.equal(all('.task-open', $('.cal-undated')).length, 8);
  await click(button('Show all 11'));
  assert.equal(all('.task-open', $('.cal-undated')).length, 11);
  assert.equal(nameOf(document.activeElement), 'Show fewer');
});

// ---------------------------------------------------------------- week
test('phone: a list of the week, each day adds a task, buttons move by a week', async () => {
  const { t } = await open(['A', 'B'], { A: { due: '2026-05-18', labelIds: ['quick'], priority: 'high' }, B: { due: '2026-05-25' } }, { phone: true });
  assert.equal($('[role="grid"]'), null);
  assert.equal(title(), '18 to 24 May 2026');
  assert.equal(all('.cal-day').length, 7);
  assert.equal(nameOf(day('2026-05-18')), 'Monday 18 May 2026, 1 task, 1 overdue. Add a task');
  assert.match(byId(`open-${t.A.id}`).textContent, /Overdue.*High priority.*Quick/s);
  await click(button('Next week'));
  assert.equal(title(), '25 to 31 May 2026');
  assert.ok(byId(`open-${t.B.id}`));
  await click(day('2026-05-27'));
  assert.equal(field('Date').value, '2026-05-27');
});

test('turning the screen swaps month and week around the same day, and keeps focus', async () => {
  await open(['A']);
  day(TODAY).focus();
  await key('PageDown');
  await setWide(false);
  assert.equal(title(), '15 to 21 June 2026');
  assert.equal(document.activeElement.id, 'day-2026-06-20');
  await setWide(true);
  assert.equal(title(), 'June 2026');
  assert.equal(watchers.size, 1, 'one listener, however often it is drawn');
});

// ---------------------------------------------------------------- the file
async function withDownloads(run) {
  const made = []; const revoked = []; const clicks = [];
  const real = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, make: document.createElement };
  URL.createObjectURL = (b) => { made.push(b); return `blob:${made.length}`; };
  URL.revokeObjectURL = (u) => revoked.push(u);
  document.createElement = (tag) => { const el = real.make(tag); if (tag === 'a') el.click = () => clicks.push([el.getAttribute('href') ?? el.href, el.getAttribute('download') ?? el.download]); return el; };
  try { await run({ made, revoked, clicks }); } finally { URL.createObjectURL = real.create; URL.revokeObjectURL = real.revoke; document.createElement = real.make; }
}

test('Download .ics: every dated task of the board whatever the filters, without notes unless ticked', async () => {
  const { board } = await open(['A', 'B', 'C'], { A: { due: TODAY, notes: 'Secret note', priority: 'high' }, B: { due: '2026-06-02', dueTime: '09:00' } });
  const session = boardSession(board.id);
  session.filters = { ...session.filters, priority: ['high'] }; session.refresh();
  await withDownloads(async ({ made, clicks }) => {
    await click(button('Download .ics'));
    assert.match(sheet().textContent, /2 tasks/);
    assert.match(sheet().textContent, /This file is a snapshot and won’t update itself\./);
    assert.match(sheet().textContent, /[Aa]nyone who has the file can read/);
    const box = $('input', sheet());
    assert.equal(box.getAttribute('type'), 'checkbox');
    assert.equal(box.getAttribute('checked'), null, 'off to begin with');
    await click(button('Download .ics', sheet()));
    assert.deepEqual(clicks, [['blob:1', ICS_NAME]]);
    assert.match(made[0].type, /^text\/calendar/);
    const text = await made[0].text();
    assert.doesNotMatch(text, /Secret note/);
    assert.deepEqual(parseIcs(text).kids.map((e) => prop(e, 'SUMMARY')), ['A', 'B']);
    assert.equal(all('.sheet').length, 0);
    assert.match(toastText(), /ics/);

    await click(button('Download .ics'));
    $('input', sheet()).checked = true;
    await click(button('Download .ics', sheet()));
    assert.equal(textOf(parseIcs(await made[1].text()).kids[0], 'DESCRIPTION'), 'Garden / Plan · High priority\nSecret note');
  });
});

test('with nothing to put in a file it says so instead of offering one', async () => {
  await open(['A']);
  await click(button('Download .ics'));
  assert.match(sheet().textContent, /no tasks with a date/i);
  assert.equal(button('Download .ics', sheet()), undefined);
});

test('the demo board says why there is no file, though its tasks have dates', async () => {
  const { store } = await open([]);
  await store.loadDemo(TODAY); await settle();
  const demo = store.state.boards.find((b) => b.isDemo && store.listTasks(b.id).some((t) => t.due && !t.doneAt));
  openCalendarFileSheet(store, demo.id);
  assert.match(sheet().textContent, /Demo tasks don’t go in calendar files/);
  assert.doesNotMatch(sheet().textContent, /no tasks with a date/i);
  assert.equal(button('Download .ics', sheet()), undefined);
  await escape();
});

test('closing the share sheet keeps the file sheet open and claims nothing', async () => {
  await open(['A'], { A: { due: TODAY } });
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const using = (share) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { canShare: () => true, share } });
  try {
    await withDownloads(async ({ clicks }) => {
      using(async () => { throw Object.assign(new Error('closed'), { name: 'AbortError' }); });
      await click(button('Download .ics'));
      const before = all('.toast').length;
      await click(button('Download .ics', sheet()));
      assert.equal(all('.sheet').length, 1, 'still there to try again');
      assert.deepEqual([all('.toast').length, clicks.length], [before, 0]);
      using(async () => {});
      await click(button('Download .ics', sheet()));
      assert.equal(all('.sheet').length, 0);
      assert.match(toastText(), /Calendar file ready/);
    });
  } finally {
    // Node 20 has no navigator of its own, so there may be nothing to put back.
    if (real) Object.defineProperty(globalThis, 'navigator', real); else delete globalThis.navigator;
  }
});

test('saveIcs: shares where the browser can (home-screen apps ignore downloads), else downloads', async () => {
  const shared = [];
  const nav = (share) => ({ canShare: () => true, share });
  await withDownloads(async ({ clicks }) => {
    assert.equal(await saveIcs('X', { nav: nav(async (d) => { shared.push(d.files[0]); }) }), 'shared');
    assert.deepEqual([shared[0]?.name, await shared[0]?.text(), clicks.length], [ICS_NAME, 'X', 0]);
    assert.equal(await saveIcs('X', { nav: nav(async () => { throw Object.assign(new Error(), { name: 'AbortError' }); }) }), 'cancelled');
    assert.equal(clicks.length, 0);
    assert.equal(await saveIcs('X', { nav: nav(async () => { throw new Error('NotAllowed'); }) }), 'downloaded');
    assert.equal(await saveIcs('X', { nav: {} }), 'downloaded');
    assert.equal(clicks.length, 2);
  });
});

test('the file’s address is released afterwards', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withDownloads(async ({ revoked }) => {
    await saveIcs('X', { nav: {} });
    assert.deepEqual(revoked, [], 'not before the browser has read it');
    t.mock.timers.tick(60000);
    assert.deepEqual(revoked, ['blob:1']);
  });
});
