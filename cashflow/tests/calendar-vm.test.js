// Month and week view-models: js/ui/calendar-vm.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthGrid, weekList, unscheduled, moveDay } from '../js/ui/calendar-vm.js';

const TODAY = '2026-05-20'; // a Wednesday
let n = 0;
const task = (o = {}) => ({ id: `t${++n}`, title: 'T', priority: 'none', order: 'V', ...o });
const flat = (g) => g.weeks.flat();
const dates = (g) => flat(g).map((d) => d.date);

test('May 2026, Monday first: whole weeks from 27 April to 31 May', () => {
  const g = monthGrid(TODAY, []);
  assert.equal(g.label, 'May 2026');
  assert.deepEqual(g.weekdays.map((d) => d.short), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.equal(g.weekdays[0].long, 'Monday');
  assert.equal(g.weeks.length, 5);
  assert.ok(g.weeks.every((w) => w.length === 7));
  assert.deepEqual([dates(g)[0], dates(g).at(-1)], ['2026-04-27', '2026-05-31']);
  assert.deepEqual(flat(g).filter((d) => d.isToday).map((d) => d.date), [TODAY]);
  assert.deepEqual(flat(g).filter((d) => !d.inMonth).map((d) => d.day), [27, 28, 29, 30]);
});

test('Sunday first', () => {
  const g = monthGrid(TODAY, [], { weekStartsOn: 0 });
  assert.equal(g.weekdays[0].short, 'Sun');
  assert.deepEqual([dates(g)[0], dates(g).at(-1), g.weeks.length], ['2026-04-26', '2026-06-06', 6]);
});

test('every month of 2024 to 2032 has each of its days once, in order, in the right weekday column', () => {
  for (let y = 2024; y <= 2032; y++) for (let m = 1; m <= 12; m++) for (const weekStartsOn of [0, 1]) {
    const month = `${y}-${String(m).padStart(2, '0')}`;
    const g = monthGrid(TODAY, [], { month, weekStartsOn });
    const all = dates(g);
    all.forEach((d, i) => { if (i) assert.equal(Date.parse(d) - Date.parse(all[i - 1]), 86400000, d); assert.equal(new Date(d).getUTCDay(), (i + weekStartsOn) % 7, d); });
    assert.equal(flat(g).filter((d) => d.inMonth).length, new Date(Date.UTC(y, m, 0)).getUTCDate(), month);
    assert.ok(g.weeks.every((w) => w.some((d) => d.inMonth)), `${month}: no empty week`);
  }
});

test('year ends and leap days', () => {
  const dec = monthGrid(TODAY, [], { month: '2026-12' });
  assert.deepEqual([dec.label, dates(dec)[0], dates(dec).at(-1)], ['December 2026', '2026-11-30', '2027-01-03']);
  assert.ok(dates(monthGrid(TODAY, [], { month: '2028-02' })).includes('2028-02-29'));
  assert.ok(!dates(monthGrid(TODAY, [], { month: '2027-02' })).includes('2027-02-29'));
  assert.equal(monthGrid(TODAY, [], { month: '2027-02' }).weeks.length, 4, 'a February that fits exactly');
});

test('tasks sit on their date: open before done, then timed ones, then by priority', () => {
  const tasks = [
    task({ title: 'done', due: TODAY, dueTime: '08:00', doneAt: '2026-05-20T08:00:00Z' }), task({ title: 'low', due: TODAY, priority: 'low' }), task({ title: 'high', due: TODAY, priority: 'high' }),
    task({ title: 'six', due: TODAY, dueTime: '18:00' }), task({ title: 'nine', due: TODAY, dueTime: '09:00' }), task({ title: 'undated' }),
    task({ title: 'next month', due: '2026-06-01' }), task({ title: 'april', due: '2026-04-30' }),
  ];
  const g = monthGrid(TODAY, tasks);
  const on = (d) => flat(g).find((x) => x.date === d).tasks.map((t) => t.title);
  assert.deepEqual(on(TODAY), ['nine', 'six', 'high', 'low', 'done']);
  assert.deepEqual(on('2026-04-30'), ['april'], 'days of the month before show theirs too');
  assert.equal(flat(g).reduce((s, d) => s + d.tasks.length, 0), 6);
});

test('a day’s name has the full date, whether it is today, and what is on it', () => {
  const label = (d, tasks, today = TODAY) => flat(monthGrid(today, tasks)).find((x) => x.date === d).label;
  assert.equal(label(TODAY, []), 'Wednesday 20 May 2026, today, no tasks');
  assert.equal(label('2026-05-19', [task({ due: '2026-05-19' }), task({ due: '2026-05-19', doneAt: 'x' })]), 'Tuesday 19 May 2026, 2 tasks, 1 overdue');
  assert.equal(label('2026-05-21', [task({ due: '2026-05-21' })]), 'Thursday 21 May 2026, 1 task');
});

test('week list: seven days in order from Monday (or Sunday), with a short title', () => {
  const w = weekList(TODAY, [task({ title: 'b', due: '2026-05-24' }), task({ title: 'a', due: '2026-05-18' }), task({ due: '2026-05-25' })]);
  assert.deepEqual(w.days.map((d) => d.date), ['2026-05-18', '2026-05-19', '2026-05-20', '2026-05-21', '2026-05-22', '2026-05-23', '2026-05-24']);
  assert.deepEqual(w.days.map((d) => d.tasks.length), [1, 0, 0, 0, 0, 0, 1]);
  assert.equal(w.label, '18 to 24 May 2026');
  assert.equal(weekList(TODAY, [], { weekStartsOn: 0 }).days[0].date, '2026-05-17');
  assert.equal(weekList(TODAY, [], { date: '2026-04-30' }).label, '27 April to 3 May 2026');
  const ny = weekList(TODAY, [], { date: '2027-01-01' });
  assert.deepEqual([ny.label, ny.days[0].date, ny.days[6].date], ['28 December 2026 to 3 January 2027', '2026-12-28', '2027-01-03']);
  assert.equal(weekList(TODAY, [], { date: '2026-05-24' }).days[0].date, '2026-05-18', 'Sunday ends the week');
});

test('without a date: open ones first, in board order', () => {
  const list = unscheduled([task({ title: 'd', doneAt: 'x', order: 'A' }), task({ title: 'b', order: 'C' }), task({ title: 'a', order: 'B' }), task({ due: TODAY })]);
  assert.deepEqual(list.map((t) => t.title), ['a', 'b', 'd']);
});

test('keys move the day: arrows, Home and End in the week, Page keys by month', () => {
  const go = (k, d = TODAY, o) => moveDay(d, k, o);
  assert.deepEqual(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].map((k) => go(k)),
    ['2026-05-19', '2026-05-21', '2026-05-13', '2026-05-27', '2026-05-18', '2026-05-24', '2026-04-20', '2026-06-20']);
  assert.equal(go('ArrowRight', '2028-02-28'), '2028-02-29');
  assert.equal(go('ArrowRight', '2026-12-31'), '2027-01-01');
  assert.equal(go('PageDown', '2028-01-31'), '2028-02-29', 'no 31 February');
  assert.equal(go('Home', TODAY, { weekStartsOn: 0 }), '2026-05-17');
  assert.equal(go('a'), null);
});

const { inRange, FIRST_DAY, LAST_DAY } = await import('../js/ui/calendar-vm.js');
test('the first and last dates of the calendar draw whole weeks; a month past them shows the nearest one', () => {
  for (const weekStartsOn of [0, 1]) for (const [far, near, label] of [['9999-12', LAST_DAY, 'November 9999'], ['0001-01', FIRST_DAY, 'February 1000']]) {
    const g = monthGrid(TODAY, [], { month: far, weekStartsOn });
    assert.equal(g.label, label);
    assert.ok(dates(g).every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)), far);
    assert.ok(dates(g).includes(near));
    const w = weekList(TODAY, [], { date: `${far}-15`, weekStartsOn });
    assert.ok(w.days.some((d) => d.date === near));
  }
  assert.deepEqual(['1000-01-31', FIRST_DAY, TODAY, LAST_DAY, '9999-12-01', '10000-01-01', 'x'].map(inRange), [false, true, true, true, false, false, false]);
});
