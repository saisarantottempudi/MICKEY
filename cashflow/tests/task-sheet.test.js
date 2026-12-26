// Task, column and label forms (js/ui/task-form.js): validation and the words shown. Pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskFromForm, formOf, changedFields, copyTitle, columnFromForm, columnDeleteText, columnDoneText, labelsFromForm } from '../js/ui/task-form.js';
import { DEFAULT_COLUMNS, LIMITS, validateTask } from '../js/todos.js';

const board = { id: 'b', columns: DEFAULT_COLUMNS(), labels: [{ id: 'l1', name: 'Quick', color: 'green' }] };
const form = (over = {}) => ({ title: 'Paint', notes: '', columnId: 'todo', priority: 'none', due: '', dueTime: '', labelIds: [], checklist: [], ...over });
const errorsOf = (over) => { const r = taskFromForm(form(over), board); assert.equal(r.ok, false); return r.errors; };

test('a good form gives a record the store accepts', () => {
  const r = taskFromForm(form({ title: '  Paint   the  fence ', notes: 'a\r\nb', priority: 'high', due: '2026-05-20', dueTime: '09:30', labelIds: ['l1'], checklist: [{ id: 'c1', text: ' Brush ', done: true }] }), board);
  assert.deepEqual(r, { ok: true, rec: { title: 'Paint the fence', notes: 'a\nb', columnId: 'todo', priority: 'high', due: '2026-05-20', dueTime: '09:30', labelIds: ['l1'], checklist: [{ id: 'c1', text: 'Brush', done: true }] } });
  assert.deepEqual(validateTask({ ...r.rec, id: 't', boardId: 'b', order: 'V' }, board), []);
});

test('no date: due and time are null, which clears them in the store', () => {
  const { rec } = taskFromForm(form(), board);
  assert.deepEqual([rec.due, rec.dueTime], [null, null]);
});

test('title: required, limited, readable', () => {
  assert.deepEqual(errorsOf({ title: '  ' }), { title: 'Give the task a title.' });
  assert.deepEqual(errorsOf({ title: 'x'.repeat(201) }), { title: 'Keep the title to 200 characters or fewer.' });
  assert.equal(taskFromForm(form({ title: 'x'.repeat(200) }), board).ok, true);
  assert.match(errorsOf({ title: 'a\ud800' }).title, /can’t be saved/);
});

test('dates: real ones only; a half-typed date is not silently dropped', () => {
  assert.deepEqual(errorsOf({ due: '2026-02-30' }), { due: 'That isn’t a real date. Fix it, or clear it.' });
  assert.deepEqual(errorsOf({ due: '', dueBad: true }), { due: 'That isn’t a real date. Fix it, or clear it.' });
});

test('a year typed too long or too short is named', () => {
  for (const due of ['20266-05-20', '0026-05-20', '0202-05-20']) assert.deepEqual(errorsOf({ due }), { due: 'Check the year: it needs four digits, like 2026.' });
});

test('times: need a date, and must be a time', () => {
  assert.deepEqual(errorsOf({ dueTime: '09:30' }), { dueTime: 'A time needs a date. Add a date, or clear the time.' });
  assert.deepEqual(errorsOf({ due: '2026-05-20', dueTime: '25:00' }), { dueTime: 'Enter a time like 14:30, or clear it.' });
  assert.deepEqual(errorsOf({ due: '2026-05-20', dueTime: '', timeBad: true }), { dueTime: 'Enter a time like 14:30, or clear it.' });
});

test('notes and checklist limits', () => {
  assert.deepEqual(errorsOf({ notes: 'x'.repeat(2001) }), { notes: 'Keep the notes to 2000 characters or fewer.' });
  const items = (n, text = 'x') => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, text, done: false }));
  assert.equal(taskFromForm(form({ checklist: items(30) }), board).ok, true);
  assert.deepEqual(errorsOf({ checklist: items(31) }), { checklist: 'A checklist holds up to 30 items. Remove 1 to save.' });
  assert.deepEqual(errorsOf({ checklist: [...items(1), { id: 'z', text: ' ', done: false }] }), { checklist: 'Checklist item 2 is empty. Write something, or remove it.' });
  assert.deepEqual(errorsOf({ checklist: items(1, 'x'.repeat(121)) }), { checklist: 'Checklist item 1 is over 120 characters. Shorten it.' });
});

test('a column deleted meanwhile is an error, a label deleted meanwhile just goes', () => {
  assert.deepEqual(errorsOf({ columnId: 'gone' }), { columnId: 'That column no longer exists. Choose another one.' });
  assert.deepEqual(taskFromForm(form({ labelIds: ['l1', 'gone'] }), board).rec.labelIds, ['l1']);
});

test('several problems are all reported at once', () => {
  assert.deepEqual(Object.keys(errorsOf({ title: '', dueTime: '10:00', priority: 'urgent' })), ['title', 'priority', 'dueTime']);
});

test('saving sends only what was changed, date and time together', () => {
  const task = { title: 'Paint', notes: '', columnId: 'todo', priority: 'low', due: '2026-05-20', dueTime: '10:00', labelIds: ['l1'], checklist: [] };
  const base = formOf(task, board);
  const save = (over) => changedFields(taskFromForm({ ...base, ...over }, board).rec, taskFromForm(base, board).rec);
  assert.deepEqual(save({}), {});
  assert.deepEqual(save({ notes: 'n' }), { notes: 'n' });
  assert.deepEqual(save({ dueTime: '' }), { due: '2026-05-20', dueTime: null });
  assert.deepEqual(save({ labelIds: [] }), { labelIds: [] });
});

test('a copy keeps the title within the limit', () => {
  assert.equal(copyTitle('Paint'), 'Paint (copy)');
  assert.equal(copyTitle('x'.repeat(200)).length, 200);
  assert.match(copyTitle('x'.repeat(200)), /… \(copy\)$/);
  assert.ok(!/\p{Surrogate}/u.test(copyTitle('😀'.repeat(100))));
});

test('column form: name rules, no twins unless it already was one, at most 8', () => {
  assert.deepEqual(columnFromForm({ name: ' Next  up ', done: false }, board), { ok: true, rec: { name: 'Next up', done: false } });
  assert.match(columnFromForm({ name: '' }, board).error, /Give the column a name/);
  assert.match(columnFromForm({ name: 'x'.repeat(31) }, board).error, /30 characters/);
  assert.match(columnFromForm({ name: 'doing' }, board).error, /already has a column called “Doing”/);
  assert.equal(columnFromForm({ name: 'DOING' }, board, 'doing').ok, true);
  const full = { ...board, columns: Array.from({ length: LIMITS.columnsMax }, (_, i) => ({ id: `c${i}`, name: `C${i}`, done: false })) };
  assert.match(columnFromForm({ name: 'New' }, full).error, /up to 8 columns/);
  assert.equal(columnFromForm({ name: 'New' }, full, 'c0').ok, true);
});

test('deleting a column names where its tasks go', () => {
  assert.equal(columnDeleteText(board, 'doing', 3), 'Its 3 tasks move to the end of “To do”.');
  assert.equal(columnDeleteText(board, 'doing', 1), 'Its 1 task moves to the end of “To do”.');
  assert.equal(columnDeleteText(board, 'doing', 0), 'It has no tasks.');
  assert.equal(columnDeleteText(board, 'todo', 2), 'Its 2 tasks move to the end of “Doing”.');
});

test('deleting a column warns when that completes or reopens tasks, or leaves no done column', () => {
  const doneNext = { ...board, columns: [{ id: 'a', name: 'Inbox', done: false }, { id: 'z', name: 'Finished', done: true }, { id: 'c', name: 'Other', done: false }] };
  assert.equal(columnDeleteText(doneNext, 'a', 2), 'Its 2 tasks move to the end of “Finished”. “Finished” is a done column, so they will be marked done.');
  assert.equal(columnDeleteText(doneNext, 'a', 1), 'Its 1 task moves to the end of “Finished”. “Finished” is a done column, so it will be marked done.');
  assert.equal(columnDeleteText(doneNext, 'a', 0), 'It has no tasks.');
  assert.equal(columnDeleteText(board, 'done', 2), 'Its 2 tasks move to the end of “To do”. They will be open again. No other column marks tasks as done, so tasks can’t be ticked off until you choose one.');
});

test('changing the done setting says what happens to the tasks in it', () => {
  assert.equal(columnDoneText(false, true, 2), 'The 2 tasks in it will be marked done.');
  assert.equal(columnDoneText(true, false, 1), 'The 1 task in it will be open again.');
  assert.equal(columnDoneText(true, true, 2), '');
  assert.equal(columnDoneText(false, true, 0), '');
});

test('labels form: names, twins, limit; ids and colours kept', () => {
  assert.deepEqual(labelsFromForm([{ id: 'l1', name: ' Fast ', color: 'blue' }, { name: 'New', color: 'red' }]), { ok: true, labels: [{ id: 'l1', name: 'Fast', color: 'blue' }, { name: 'New', color: 'red' }] });
  assert.deepEqual(labelsFromForm([{ name: 'A', color: 'red' }, { name: ' ', color: 'red' }]), { ok: false, index: 1, error: 'Give this label a name, or remove it.' });
  assert.equal(labelsFromForm([{ name: 'x'.repeat(25), color: 'red' }]).error, 'Keep the name to 24 characters or fewer.');
  assert.equal(labelsFromForm([{ name: 'A', color: 'red' }, { name: 'a', color: 'blue' }]).index, 1);
  assert.match(labelsFromForm(Array.from({ length: 13 }, (_, i) => ({ name: `L${i}`, color: 'red' }))).error, /up to 12 labels/);
});
