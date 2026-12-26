// Board and table views: cards, moves, columns, filters, sorting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { FakeNode, ev } from './fake-dom.js';
import { TODAY, settle, nameOf, all, $, byId, sheet, button, toastText, said, click, key, escape, type, field, submit, undo, mount } from './todos-helpers.js';

const { boardSession } = await import('../js/ui/task-filters.js');

// ---------------------------------------------------------------- cards
test('a card says priority, date, labels and checklist progress in words', async () => {
  await mount(['A', 'B', 'C'], { tasks: {
    A: { priority: 'high', due: '2026-05-19', labelIds: ['quick'], checklist: [{ text: 'x', done: true }, { text: 'y' }, { text: 'z' }] },
    B: { due: '2026-05-19', columnId: 'done' },
    C: { title: '<img src=x onerror=1> https://example.test' },
  } });
  const [a, c, b] = all('[data-task]');
  assert.match(a.textContent, /High priority/);
  assert.match(a.textContent, /Overdue: Yesterday/);
  assert.match(a.textContent, /Quick/);
  assert.match(a.textContent, /1\/3/);
  assert.doesNotMatch(b.textContent, /Overdue/, 'a done task is never overdue');
  assert.equal(all('img, a', c).length, 0, 'titles are plain text');
  assert.match(c.textContent, /<img src=x onerror=1> https:/);
});

test('touch: only the handle stops the browser scrolling', () => {
  const css = ['todos.css', 'todos-board.css'].map((f) => readFileSync(new URL(`../css/${f}`, import.meta.url), 'utf8')).join('\n');
  const rules = [...css.matchAll(/([^{}]+)\{[^{}]*touch-action:\s*([\w-]+)/g)].map((m) => [m[1].trim().split('\n').at(-1), m[2]]);
  assert.deepEqual(rules, [['.task-grip', 'none']]);
});

test('each column shows its name, count and whether it is the done one', async () => {
  await mount();
  assert.deepEqual(all('.col-head').map((h) => h.textContent.replace(/\s+/g, ' ').trim()), ['To do3 tasks', 'Doing0 tasks', 'Done0 tasks, marks tasks as done']);
});

// ---------------------------------------------------------------- keyboard moves
test('keyboard: Space, arrows, Space moves the card, announces the final place and keeps focus', async () => {
  const { t, column } = await mount();
  byId(`grip-${t.B.id}`).focus();
  assert.equal((await key(' ')).defaultPrevented, true);
  assert.match(said(), /^Picked up “B”. To do, position 2 of 3/);
  await key('ArrowUp');
  assert.equal(said(), 'To do, position 1 of 3.');
  assert.ok($('.drop-marker'));
  assert.deepEqual(column('todo'), ['A', 'B', 'C'], 'nothing is written before the drop');
  await key(' ');
  assert.deepEqual(column('todo'), ['B', 'A', 'C']);
  assert.equal(said(), 'Moved “B” to To do, position 1 of 3');
  assert.equal(document.activeElement.id, `grip-${t.B.id}`);
  await key(' '); await key('ArrowRight'); await key(' ');
  assert.deepEqual([column('todo'), column('doing')], [['A', 'C'], ['B']]);
  assert.equal(said(), 'Moved “B” to Doing, position 1 of 1');
});

test('keyboard: Escape and losing focus both cancel without writing', async () => {
  const { t, column } = await mount();
  for (const stop of [() => key('Escape'), async () => { document.activeElement.dispatchEvent(ev('focusout', { bubbling: true })); await settle(); }]) {
    byId(`grip-${t.A.id}`).focus();
    await key(' '); await key('ArrowRight'); await stop();
    assert.match(said(), /^Move cancelled. “A” is still in To do, position 1 of 3/);
    assert.equal($('.drop-marker'), null);
    assert.deepEqual(column('todo'), ['A', 'B', 'C']);
  }
});

test('a change arriving during a move waits; the move then lands by what is there now', async () => {
  const { store, t, column, paints, task } = await mount();
  byId(`grip-${t.A.id}`).focus();
  await key(' '); await key('ArrowDown'); // between B and C
  const before = paints();
  await store.deleteTask(t.B.id); await settle(); // as a sync would
  await store.addTask({ boardId: t.A.boardId, title: 'D' }); await settle();
  assert.equal(paints(), before, 'the page is not rebuilt under the moving card');
  await key(' ');
  assert.deepEqual(column('todo'), ['A', 'C', 'D'], 'B is gone, so it sits above C');
  await key(' '); await key('ArrowDown'); // below C, above D
  await store.moveTask(t.C.id, { columnId: 'done' }); await store.moveTask(task('D').id, { columnId: 'done' });
  await key(' ');
  assert.deepEqual([column('todo'), column('done')], [['A'], ['C', 'D']]);
  assert.match(said(), /“A”.*To do, position 1 of 1/);
});

test('a move whose neighbours have both gone ends at the end of the column', async () => {
  const { store, t, column } = await mount(['A', 'B', 'C', 'D']);
  await store.moveTask(t.B.id, { columnId: 'doing' }); await store.moveTask(t.C.id, { columnId: 'doing' }); await settle();
  byId(`grip-${t.A.id}`).focus();
  await key(' '); await key('ArrowRight'); await key('ArrowDown'); // Doing, between B and C
  await store.moveTask(t.D.id, { columnId: 'doing' });
  await store.moveTask(t.B.id, { columnId: 'done' }); await store.deleteTask(t.C.id);
  await key(' ');
  assert.deepEqual(column('doing'), ['D', 'A']);
  assert.equal(said(), 'Moved “A” to Doing, position 2 of 2');
});

test('a move into a column deleted meanwhile leaves the task where it was and says so', async () => {
  const { store, board, t, column } = await mount();
  byId(`grip-${t.A.id}`).focus();
  await key(' '); await key('ArrowRight');
  await store.deleteColumn(board.id, 'doing');
  await key(' ');
  assert.deepEqual(column('todo'), ['A', 'B', 'C']);
  assert.match(toastText(), /That column was deleted. “A” is still in To do/);
  byId(`grip-${t.A.id}`).focus();
  await key(' '); await key('ArrowRight');
  await store.deleteTask(t.A.id);
  await key(' ');
  assert.match(toastText(), /“A” was deleted/);
});

// ---------------------------------------------------------------- pointer moves
// Columns are 280 wide every 300; cards 90 tall every 100, starting at 100.
FakeNode.prototype.getBoundingClientRect = function rect() {
  const col = this.closest('[data-column]');
  const x = col ? 100 + 300 * all('[data-column]').indexOf(col) : 0;
  if (this.getAttribute('data-task') === null || !col) return { left: x, right: x + 280, top: 100, bottom: 800, width: 280, height: 700 };
  const y = 100 + 100 * all('[data-task]', col).indexOf(this);
  return { left: x, right: x + 280, top: y, bottom: y + 90, width: 280, height: 90 };
};
const at = { pointerId: 1, isPrimary: true, button: 0, buttons: 1, pointerType: 'mouse', clientX: 150, clientY: 140 };
const down = (id, over = {}) => byId(id).dispatchEvent(ev('pointerdown', { bubbling: true, ...at, ...over }));
const send = (name, over = {}, on = window) => on.dispatchEvent(ev(name, { ...at, ...over }));
const lifted = () => all('.is-ghost, .is-lifted, .drop-marker').length > 0;

test('mouse: drags a card to another column; the click that ends it opens nothing, the next one does', async () => {
  const { t, column } = await mount();
  down(`open-${t.A.id}`);
  send('pointermove', { clientX: 450, clientY: 300 });
  assert.equal(lifted(), true);
  send('pointerup', { clientX: 450, clientY: 300, buttons: 0 });
  byId(`open-${t.A.id}`).dispatchEvent(ev('click', { bubbling: true }));
  await settle();
  assert.deepEqual([column('todo'), column('doing')], [['B', 'C'], ['A']]);
  assert.equal(all('.sheet').length, 0);
  assert.equal(lifted(), false);
  await click(byId(`open-${t.A.id}`));
  assert.equal(all('.sheet').length, 1);
});

test('mouse: Ctrl+click (a right-click on a Mac) never starts a drag', async () => {
  const { t, column } = await mount();
  down(`open-${t.A.id}`, { ctrlKey: true });
  send('pointermove', { clientX: 450, clientY: 300 });
  assert.equal(lifted(), false);
  send('pointerup', { clientX: 450, clientY: 300 }); await settle();
  assert.deepEqual(column('todo'), ['A', 'B', 'C']);
});

test('mouse: moving with no button held ends the drag, before or after the card lifts', async () => {
  const { t, column } = await mount();
  down(`open-${t.A.id}`);
  send('pointermove', { clientX: 450, clientY: 300, buttons: 0 }); // the pointerup was never delivered
  assert.equal(lifted(), false);
  send('pointerup', { clientX: 450, clientY: 300 }); await settle();
  assert.deepEqual(column('todo'), ['A', 'B', 'C']);
  down(`open-${t.A.id}`);
  send('pointermove', { clientX: 450, clientY: 300 });
  send('pointermove', { clientX: 460, clientY: 300, buttons: 0 });
  assert.equal(lifted(), false);
  send('pointerup', { clientX: 460, clientY: 300 }); await settle();
  assert.deepEqual(column('todo'), ['A', 'B', 'C']);
  assert.match(said(), /^Move cancelled/);
});

for (const [what, name] of [['a context menu', 'contextmenu'], ['pointercancel', 'pointercancel'], ['the window losing focus', 'blur']]) {
  test(`mouse: ${what} cancels, both a press and a drag`, async () => {
    const { t, column } = await mount();
    for (const lift of [false, true]) {
      down(`open-${t.A.id}`);
      if (lift) send('pointermove', { clientX: 450, clientY: 300 });
      send(name);
      assert.equal(lifted(), false);
      send('pointermove', { clientX: 460, clientY: 300 });
      assert.equal(lifted(), false, 'and it does not start again');
      send('pointerup', { clientX: 460, clientY: 300 }); await settle();
      assert.deepEqual(column('todo'), ['A', 'B', 'C']);
    }
  });
}

test('touch: a long press on the handle shows no menu and the drag carries on', async () => {
  const { t, column } = await mount();
  const touch = { pointerType: 'touch' };
  down(`open-${t.A.id}`, touch);
  send('pointermove', { ...touch, clientY: 300 });
  assert.equal(lifted(), false, 'not from the card body');
  down(`grip-${t.A.id}`, touch);
  const menu = ev('contextmenu', { ...at, ...touch });
  window.dispatchEvent(menu);
  assert.equal(menu.defaultPrevented, true);
  send('pointermove', { ...touch, clientY: 380 });
  send('pointerup', { ...touch, clientY: 380 }); await settle();
  assert.deepEqual(column('todo'), ['B', 'C', 'A']);
});

// ---------------------------------------------------------------- announcements
test('announcements: the region is there, empty and live, before the first message; a repeat is read again', async () => {
  const { t } = await mount();
  const region = $('.announcer');
  assert.ok(region, 'the board brings it');
  assert.equal(region.textContent, '');
  assert.equal(region.getAttribute('aria-live'), 'assertive');
  assert.equal(region.getAttribute('aria-atomic'), 'true', 'read whole, not only the words that changed');
  byId(`grip-${t.A.id}`).focus();
  document.activeElement.dispatchEvent(ev('keydown', { key: ' ', bubbling: true }));
  assert.equal(region.textContent, '', 'the message comes in a later task');
  await settle();
  assert.match(region.textContent, /^Picked up/);
  await key('ArrowUp');
  assert.equal(region.textContent, 'Already at the top of To do.');
  document.activeElement.dispatchEvent(ev('keydown', { key: 'ArrowUp', bubbling: true }));
  assert.equal(region.textContent, '', 'cleared first');
  await settle();
  assert.equal(region.textContent, 'Already at the top of To do.');
  assert.equal($('.announcer'), region);
  await key('Escape');
});

// ---------------------------------------------------------------- Move to… menu
test('Move to… lists the columns and places; Undo puts it back exactly', async () => {
  const { t, column } = await mount();
  await click(byId(`move-${t.B.id}`));
  assert.equal($('.sheet-title', sheet()).textContent, 'Move task');
  assert.equal($('[aria-current="true"]', sheet()).textContent.includes('To do'), true);
  await click(all('button', sheet()).find((b) => b.textContent === 'Doing'));
  assert.deepEqual([column('todo'), column('doing')], [['A', 'C'], ['B']]);
  assert.match(toastText(), /Moved “B” to Doing, position 1 of 1/);
  assert.equal(document.activeElement.id, `move-${t.B.id}`);
  await undo();
  assert.deepEqual(column('todo'), ['A', 'B', 'C']);
  for (const [name, order] of [['Down one', 'ACB'], ['To the top', 'BAC'], ['To the bottom', 'ACB'], ['Up one', 'ABC']]) {
    await click(byId(`move-${t.B.id}`));
    await click(button(name, sheet()));
    assert.equal(column('todo').join(''), order, name);
  }
});

test('pressing the handle without dragging opens the same menu', async () => {
  const { t } = await mount();
  await click(byId(`grip-${t.A.id}`));
  assert.equal($('.sheet-title', sheet()).textContent, 'Move task');
});

// ---------------------------------------------------------------- columns
test('columns: add, rename and the done setting', async () => {
  const { store, column } = await mount();
  const names = () => store.state.boards[0].columns.map((c) => `${c.name}${c.done ? '*' : ''}`);
  await click(button('Add column'));
  assert.equal(field('Name').getAttribute('maxlength'), '30');
  await submit();
  assert.match(sheet().textContent, /Give the column a name/);
  type(field('Name'), 'Later');
  await submit();
  assert.deepEqual(names(), ['To do', 'Doing', 'Done*', 'Later']);
  await click(button('Column options: To do'));
  type(field('Name'), 'Inbox');
  const box = $('input.switch', sheet());
  box.checked = true; box.dispatchEvent(ev('change', { bubbling: true }));
  assert.match(sheet().textContent, /The 3 tasks in it will be marked done/);
  await submit();
  assert.deepEqual(names(), ['Inbox*', 'Doing', 'Done*', 'Later']);
  assert.equal(store.listTasks(store.state.boards[0].id).every((t) => t.doneAt), true);
  assert.deepEqual(column('todo'), ['A', 'B', 'C']);
});

test('deleting a column asks on top of its sheet; Cancel keeps an unsaved rename', async () => {
  const { store } = await mount();
  await click(button('Column options: Doing'));
  type(field('Name'), 'Under way');
  await click(button('Delete', sheet()));
  assert.equal(all('.sheet').length, 2);
  await click(button('Cancel', sheet()));
  assert.equal(all('.sheet').length, 1);
  assert.equal(field('Name').value, 'Under way');
  await click(button('Delete', sheet()));
  await click(button('Delete column', sheet()));
  assert.equal(all('.sheet').length, 0);
  assert.deepEqual(store.state.boards[0].columns.map((c) => c.id), ['todo', 'done']);
});

test('deleting a column names the destination, warns, and Undo restores it with its tasks', async () => {
  const { store, board, column } = await mount();
  await store.updateBoard(board.id, { columns: [{ id: 'todo', name: 'Inbox', done: false }, { id: 'done', name: 'Finished', done: true }, { id: 'x', name: 'X', done: false }] }); await settle();
  await click(button('Column options: Inbox'));
  await click(button('Delete', sheet()));
  assert.match(sheet().textContent, /Its 3 tasks move to the end of “Finished”. “Finished” is a done column, so they will be marked done/);
  assert.equal(nameOf(document.activeElement), 'Cancel');
  await click(button('Delete column', sheet()));
  assert.deepEqual(column('done'), ['A', 'B', 'C']);
  await undo();
  assert.deepEqual(column('todo'), ['A', 'B', 'C']);
  assert.deepEqual(store.state.boards[0].columns.map((c) => c.id), ['todo', 'done', 'x']);
});

test('a deleted column takes its button with it: focus goes to a column that is left, not to nowhere', async () => {
  await mount();
  await click(button('Column options: Doing'));
  await click(button('Delete', sheet()));
  await click(button('Delete column', sheet()));
  assert.equal(document.activeElement.id, 'col-todo');
  await undo();
  assert.equal(document.activeElement.id, 'col-doing', 'Undo brings the focus back to it');
});

test('two columns at least, eight at most', async () => {
  const two = [{ id: 'a', name: 'One', done: false }, { id: 'b', name: 'Two', done: true }];
  const { store, board } = await mount([], { boardOver: { columns: two } });
  await click(button('Column options: One'));
  assert.equal(button('Delete', sheet()).disabled, true);
  assert.match(sheet().textContent, /at least 2 columns/);
  await escape();
  await store.updateBoard(board.id, { columns: [...two, ...Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, name: `C${i}`, done: false }))] }); await settle();
  assert.equal(button('Add column'), undefined);
  assert.match($('.board-end').textContent, /8 columns/);
});

// ---------------------------------------------------------------- filters
test('search is debounced, counts N of M, shows a chip, and Clear brings everything back', async () => {
  const { board, shown } = await mount(['Paint', 'Dig', 'Paint more']);
  const count = () => $('.filter-count').textContent;
  assert.equal(count(), '3 tasks');
  type(byId('task-search'), 'PAINT');
  assert.deepEqual(shown('todo'), ['Paint', 'Dig', 'Paint more'], 'not yet');
  await settle(260);
  assert.deepEqual(shown('todo'), ['Paint', 'Paint more']);
  assert.equal(count(), '2 of 3 tasks');
  assert.ok(button('Remove filter: “PAINT”'));
  await click(button('Clear filters'));
  assert.equal(count(), '3 tasks');
  assert.equal(byId('task-search').value, '');
  assert.equal(boardSession(board.id).text, '');
});

test('filters: chosen in the sheet, shown as chips, kept across views and writes, never stored', async () => {
  const { store, board, t, shown } = await mount(['A', 'B', 'C'], { tasks: { A: { labelIds: ['quick'], priority: 'high' }, B: { labelIds: ['quick'] } } });
  const before = JSON.stringify(store.state);
  await click(byId('task-filter'));
  await click(button('Quick', sheet()));
  assert.equal(button('Quick', sheet()).getAttribute('aria-pressed'), 'true');
  await click(button('High', sheet()));
  await click(button('Show 1 task', sheet()));
  assert.deepEqual(shown('todo'), ['A']);
  assert.equal(JSON.stringify(store.state), before);
  await store.updateTask(t.B.id, { notes: 'x' }); await settle();
  assert.deepEqual(shown('todo'), ['A'], 'a re-render keeps them');
  location.hash = `#/todos/${board.id}?view=table`; await settle();
  assert.equal(all('tbody tr').length, 1);
  await click(button('Remove filter: High priority'));
  assert.equal(all('tbody tr').length, 2);
});

test('moving among filtered cards lands next to the card seen; the count is of what is shown', async () => {
  const { t, column } = await mount(['A1', 'hidden', 'A2', 'A3']);
  type(byId('task-search'), 'a'); await settle(260);
  byId(`grip-${t.A3.id}`).focus();
  await key(' '); await key('ArrowUp'); await key(' ');
  assert.deepEqual(column('todo'), ['A1', 'A3', 'hidden', 'A2']);
  assert.equal(said(), 'Moved “A3” to To do, position 2 of 3 shown');
});

// ---------------------------------------------------------------- table
test('table: sortable headers carry aria-sort; one is always active', async () => {
  await mount(['B', 'C', 'A'], { view: 'table', tasks: { B: { priority: 'low' }, C: { priority: 'high', due: TODAY }, A: { columnId: 'doing' } } });
  const rows = () => all('tbody tr').map((r) => $('.task-title', r).textContent).join('');
  const sorts = () => all('th').map((h) => h.getAttribute('aria-sort'));
  assert.equal(rows(), 'BCA');
  assert.deepEqual(sorts(), ['none', 'ascending', 'none', 'none', null]);
  await click(byId('sort-title'));
  assert.equal(rows(), 'ABC');
  assert.deepEqual(sorts(), ['ascending', 'none', 'none', 'none', null]);
  assert.equal(document.activeElement.id, 'sort-title');
  await click(byId('sort-title'));
  assert.equal(rows(), 'CBA');
  await click(byId('sort-priority'));
  assert.equal(rows(), 'CBA');
  assert.deepEqual(sorts(), ['none', 'none', 'descending', 'none', null]);
});

test('table: status, priority and due open sheets that edit in place', async () => {
  const { t, task } = await mount(['A'], { view: 'table' });
  await click(button('Status: To do. Change status of A'));
  assert.equal(button('To the top', sheet()), undefined, 'no reordering from a sorted table');
  await click(all('button', sheet()).find((b) => b.textContent === 'Done'));
  assert.ok(task('A').doneAt);
  await click(button('Priority: None. Change priority of A'));
  await click(all('button', sheet()).find((b) => b.textContent === 'High'));
  assert.equal(task('A').priority, 'high');
  await undo();
  assert.equal(task('A').priority, 'none');
  await click(button('Due: none. Change due date of A'));
  assert.equal(document.activeElement, field('Date'));
  assert.ok(byId(`due-${t.A.id}`));
});

