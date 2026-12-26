// The task sheet and the labels sheet, opened from the board, the table and Today.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ev } from './fake-dom.js';
import { TODAY, settle, nameOf, all, $, byId, sheet, button, toastText, click, escape, type, field, submit, undo, mount } from './todos-helpers.js';

const { openTaskSheet } = await import('../js/ui/task-sheet.js');

// ---------------------------------------------------------------- task sheet
test('new task: from a column, with every field; the title is required', async () => {
  const { task } = await mount([]);
  await click(button('Add task to Doing'));
  await submit();
  assert.match(sheet().textContent, /Give the task a title/);
  assert.equal(field('Title').getAttribute('aria-invalid'), 'true');
  assert.equal(field('Title').getAttribute('maxlength'), '200');
  assert.ok(field('Title').getAttribute('aria-describedby').split(' ').some((id) => /Give the task a title/.test(byId(id)?.textContent)));
  type(field('Title'), 'Dig');
  type(field('Notes'), 'Deep');
  type(field('Date'), '2026-05-21');
  type(field('Time'), '09:15');
  await click(button('High', sheet()));
  await click(button('Quick', sheet()));
  type(field('Add an item'), 'Spade');
  await click(button('Add item', sheet()));
  type(field('Add an item'), 'Left typed'); // not added yet: saving keeps it
  await submit();
  const { id, checklist, order, createdAt, updatedAt, boardId, ...rest } = task('Dig');
  assert.deepEqual(rest, { title: 'Dig', notes: 'Deep', columnId: 'doing', due: '2026-05-21', dueTime: '09:15', priority: 'high', labelIds: ['quick'] });
  assert.deepEqual(checklist.map((c) => [c.text, c.done]), [['Spade', false], ['Left typed', false]]);
});

test('time without a date is refused; the time field only shows with a date', async () => {
  const { t, ctx, task } = await mount(['A'], { tasks: { A: { due: TODAY, dueTime: '10:00' } } });
  openTaskSheet(ctx, { taskId: t.A.id });
  type(field('Date'), '');
  await submit();
  assert.match(sheet().textContent, /A time needs a date/);
  type(field('Time'), '');
  await submit();
  assert.deepEqual([task('A').due, task('A').dueTime], [undefined, undefined]);
  openTaskSheet(ctx, { taskId: t.A.id });
  assert.equal(field('Time').closest('.time-field').hidden, true);
});

test('editing saves only what changed, so another device’s edit survives', async () => {
  const { store, t, ctx, task } = await mount(['A']);
  openTaskSheet(ctx, { taskId: t.A.id });
  type(field('Notes'), 'mine');
  await store.updateTask(t.A.id, { title: 'A2', columnId: 'doing' });
  await submit();
  assert.deepEqual([task('A2').notes, task('A2').columnId], ['mine', 'doing']);
});

test('checklist: tick, reorder, remove, at most 30', async () => {
  const { t, ctx, task } = await mount(['A'], { tasks: { A: { checklist: [{ text: 'x' }, { text: 'y' }, { text: 'z' }] } } });
  openTaskSheet(ctx, { taskId: t.A.id });
  await click(button('Move up: y', sheet()));
  assert.equal(nameOf(document.activeElement), 'Move down: y', 'at the top, focus moves to the button that still works');
  const box = all('input', sheet()).find((i) => i.getAttribute('aria-label') === 'Done: y');
  box.checked = true; box.dispatchEvent(ev('change', { bubbling: true }));
  await click(button('Remove: z', sheet()));
  await submit();
  assert.deepEqual(task('A').checklist.map((c) => [c.text, c.done]), [['y', true], ['x', false]]);
  openTaskSheet(ctx, { taskId: t.A.id });
  for (let i = 0; i < 28; i++) { type(field('Add an item'), `i${i}`); button('Add item', sheet()).dispatchEvent(ev('click', { bubbling: true })); }
  assert.equal(button('Add item', sheet()).disabled, true);
  assert.match(sheet().textContent, /30 of 30/);
});

test('unsaved edits: Escape asks first; Keep editing keeps them; Discard drops them', async () => {
  const { t, ctx, task } = await mount(['A']);
  openTaskSheet(ctx, { taskId: t.A.id });
  await escape();
  assert.equal(all('.sheet').length, 0, 'nothing changed: closes at once');
  openTaskSheet(ctx, { taskId: t.A.id });
  type(field('Title'), 'Changed');
  await escape();
  assert.equal(all('.sheet').length, 2);
  assert.match(sheet().textContent, /haven’t been saved/);
  await escape(); // only closes the question
  assert.equal(all('.sheet').length, 1);
  assert.equal(field('Title').value, 'Changed');
  await click($('.sheet-scrim'));
  await click(button('Keep editing'));
  assert.equal(field('Title').value, 'Changed');
  await click(button('Close', sheet()));
  await click(button('Discard changes'));
  assert.equal(all('.sheet').length, 0);
  assert.equal(task('A').title, 'A');
  openTaskSheet(ctx, { taskId: t.A.id });
  assert.equal(field('Title').value, 'A');
});

test('unsaved edits: leaving the page keeps a draft that comes back', async () => {
  const { t, ctx, task } = await mount(['A']);
  openTaskSheet(ctx, { taskId: t.A.id });
  type(field('Title'), 'Draft');
  location.hash = '#/todos'; await settle();
  assert.equal(all('.sheet').length, 0);
  assert.match(toastText(), /“Draft” has unsaved changes/);
  await undo(); // the toast's Keep editing
  assert.equal(field('Title').value, 'Draft');
  await submit();
  assert.equal(task('Draft').id, t.A.id);
  openTaskSheet(ctx, { taskId: t.A.id });
  assert.doesNotMatch(sheet().textContent, /picked up where you left off/i);
});

test('duplicate and delete, each with Undo', async () => {
  const { store, t, ctx, column, task } = await mount(['A', 'B'], { tasks: { A: { notes: 'n', priority: 'low', labelIds: ['wait'], checklist: [{ text: 'x', done: true }] } } });
  await click(byId(`open-${t.A.id}`));
  await click(button('Duplicate', sheet()));
  assert.deepEqual(column('todo'), ['A', 'B', 'A (copy)']);
  const c = task('A (copy)');
  assert.deepEqual([c.notes, c.priority, c.labelIds, c.checklist.map((x) => [x.text, x.done])], ['n', 'low', ['wait'], [['x', true]]]);
  assert.notEqual(c.checklist[0].id, task('A').checklist[0].id);
  await undo();
  assert.deepEqual(column('todo'), ['A', 'B']);
  await click(byId(`open-${t.A.id}`));
  await click(button('Delete', sheet()));
  assert.deepEqual(column('todo'), ['B']);
  assert.equal(document.activeElement.id, `open-${t.B.id}`, 'focus goes to the next card');
  await undo();
  assert.deepEqual(column('todo'), ['A', 'B']);
  assert.equal(document.activeElement.id, `open-${t.A.id}`);
  assert.equal(store.state.tasks.length, 2);
});

test('deleting with unsaved edits keeps them as a draft, there again after Undo', async () => {
  const { t, ctx, task } = await mount(['A'], { tasks: { A: { checklist: [{ text: 'x' }] } } });
  openTaskSheet(ctx, { taskId: t.A.id });
  type(field('Title'), 'Half written');
  type(field('Add an item'), 'typed only');
  await click(button('Delete', sheet()));
  assert.equal(all('.sheet').length, 0);
  await undo();
  assert.equal(task('A').title, 'A', 'the task comes back as it was saved');
  openTaskSheet(ctx, { taskId: t.A.id });
  assert.equal(field('Title').value, 'Half written');
  await submit();
  assert.deepEqual(task('Half written').checklist.map((c) => c.text), ['x', 'typed only']);
});

test('items typed but not added, over two drafts, each get an id of their own', async () => {
  const { t, ctx, task } = await mount(['A']);
  for (const text of ['one', 'two']) {
    openTaskSheet(ctx, { taskId: t.A.id });
    type(field('Add an item'), text);
    location.hash = text === 'one' ? '#/todos' : '#/habits'; await settle();
  }
  openTaskSheet(ctx, { taskId: t.A.id });
  assert.equal(all('.check-row', sheet()).length, 2);
  const buttons = all('.check-tools button', sheet()).map((b) => b.id);
  assert.equal(new Set(buttons).size, buttons.length, 'no two rows share an id');
  assert.ok(buttons.every((id) => !id.endsWith('typed')));
  await submit();
  const { checklist } = task('A');
  assert.deepEqual(checklist.map((c) => c.text), ['one', 'two']);
  assert.ok(checklist.every((c) => c.id !== 'typed'));
  assert.notEqual(checklist[0].id, checklist[1].id);
});

test('saving twice in a row adds one task', async () => {
  const { store, board, ctx } = await mount([]);
  openTaskSheet(ctx, { boardId: board.id });
  type(field('Title'), 'Once');
  const form = $('form', sheet());
  for (let i = 0; i < 2; i++) form.dispatchEvent(ev('submit'));
  await settle();
  assert.deepEqual(store.state.tasks.map((x) => x.title), ['Once']);
});

test('duplicating with unsaved edits asks to save first', async () => {
  const { t, ctx, column } = await mount(['A']);
  openTaskSheet(ctx, { taskId: t.A.id });
  type(field('Title'), 'Z');
  await click(button('Duplicate', sheet()));
  assert.match(sheet().textContent, /Save your changes first/);
  assert.deepEqual(column('todo'), ['A']);
});

test('defaults for a new task (the calendar’s day) are filled in and don’t count as edits', async () => {
  const { board, ctx } = await mount([]);
  openTaskSheet(ctx, { boardId: board.id, defaults: { due: '2026-06-01' } });
  assert.equal(field('Date').value, '2026-06-01');
  assert.equal(field('Time').closest('.time-field').hidden, false);
  await escape();
  assert.equal(all('.sheet').length, 0);
});

test('a task that is gone, or whose board or space is archived, only says so', async () => {
  const { store, space, board, t, ctx } = await mount(['A']);
  openTaskSheet(ctx, { taskId: 'nope' });
  assert.match(toastText(), /no longer here/);
  const refused = async () => {
    for (const what of [{ taskId: t.A.id }, { boardId: board.id }]) openTaskSheet(ctx, what);
    assert.equal(all('.sheet').length, 0);
    await settle();
  };
  await store.updateBoard(board.id, { archived: true });
  await refused();
  await store.updateBoard(board.id, { archived: false });
  await store.updateSpace(space.id, { archived: true });
  await refused();
});

// ---------------------------------------------------------------- labels
test('labels: create and rename from the task sheet without losing its edits', async () => {
  const { store, t, ctx, task } = await mount(['A'], { tasks: { A: { labelIds: ['quick'] } } });
  openTaskSheet(ctx, { taskId: t.A.id });
  type(field('Title'), 'A9');
  await click(button('Edit labels', sheet()));
  const names = () => all('.label-row input', sheet());
  assert.deepEqual(names().map((i) => i.value), ['Quick', 'Waiting']);
  assert.equal(names()[0].getAttribute('maxlength'), '24');
  type(names()[0], 'Fast');
  await click(button('Add label', sheet()));
  await submit();
  assert.match(sheet().textContent, /Give this label a name/);
  type(names()[2], 'New one');
  await submit();
  assert.equal(all('.sheet').length, 1);
  assert.equal(field('Title').value, 'A9');
  await click(button('New one', sheet()));
  await submit();
  const labels = store.state.boards[0].labels;
  assert.deepEqual(labels.map((l) => l.name), ['Fast', 'Waiting', 'New one']);
  assert.deepEqual(task('A9').labelIds, ['quick', labels[2].id]);
});

test('labels: twelve at most', async () => {
  const labels = Array.from({ length: 12 }, (_, i) => ({ id: `l${i}`, name: `L${i}`, color: 'blue' }));
  const { t, ctx } = await mount(['A'], { boardOver: { labels } });
  openTaskSheet(ctx, { taskId: t.A.id });
  await click(button('Edit labels', sheet()));
  assert.equal(button('Add label', sheet()).disabled, true);
  assert.match(sheet().textContent, /12 of 12/);
});

test('a new task the filters would hide says so', async () => {
  const { ctx, board } = await mount(['A']);
  type(byId('task-search'), 'zzz'); await settle(260);
  openTaskSheet(ctx, { boardId: board.id });
  type(field('Title'), 'Other');
  await submit();
  assert.match(toastText(), /Added Other. The filters are hiding it/);
});

// ---------------------------------------------------------------- Today
test('Today: a row opens the task sheet, which links to its board', async () => {
  const { t, board } = await mount(['A'], { tasks: { A: { due: TODAY } } });
  location.hash = '#/todos'; await settle();
  await click(byId(`open-${t.A.id}`));
  assert.equal(field('Title').value, 'A');
  assert.equal($('a', sheet()).getAttribute('href'), `#/todos/${board.id}`);
});
