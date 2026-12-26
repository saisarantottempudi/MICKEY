// To-dos screens on the fake document with the real store: ticking and Undo, archive and delete, the
// navigation, and the two sheets. mount() does what the router in js/app.js does around a view.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeNode, installFakeDom } from './fake-dom.js';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';
import { DEFAULT_COLUMNS, groupByColumn } from '../js/todos.js';

const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => { const t = realTimeout(fn, ms, ...a); if (ms > 1000) t.unref(); return t; }; // toasts
installFakeDom();
const { render, chrome } = await import('../js/ui/todos.js');
const { completeTask, setArchived, openDeleteSheet } = await import('../js/ui/todos-actions.js');
const { openSpaceSheet } = await import('../js/ui/space-sheet.js');
const { openBoardSheet } = await import('../js/ui/board-sheet.js');

const TODAY = '2026-05-20';
const LONG = 'x'.repeat(40);
const settle = () => new Promise((r) => realTimeout(r, 25));
const nameOf = (e) => e.getAttribute('aria-label') || e.textContent.trim();
const all = (sel) => document.querySelectorAll(sel);
const button = (name, root = document) => root.querySelectorAll('button').find((e) => nameOf(e) === name);
const toastText = () => all('.toast').at(-1)?.textContent ?? '';
const focused = () => document.activeElement.id || document.activeElement.tagName;
async function click(el) { assert.ok(el, 'nothing to click'); el.focus(); el.dispatchEvent(new Event('click')); await settle(); }
const undo = () => click(all('.toast-action').at(-1));
async function submit() { document.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true })); await settle(); }

let n = 0;
async function mount(titles = []) {
  installFakeDom();
  let hash = '#/todos';
  Object.defineProperty(globalThis, 'location', { configurable: true, value: {
    get hash() { return hash; },
    set hash(v) { if (v === hash) return; hash = v; realTimeout(() => window.dispatchEvent(new Event('hashchange')), 0); },
  } });
  const store = await createStore(await openDb(`ui-${++n}`));
  const space = await store.addSpace({ name: 'Garden' });
  const board = await store.addBoard({ spaceId: space.id, name: 'Plan' });
  const t = {};
  for (const title of titles) t[title] = await store.addTask({ boardId: board.id, title, due: TODAY });
  const side = new FakeNode('nav'); side.setAttribute('class', 'module-side');
  const main = new FakeNode('main'); main.setAttribute('id', 'main');
  document.body.append(side, main);
  const paint = (focusMain = false) => {
    const ctx = { store, today: TODAY };
    const view = render(ctx);
    side.replaceChildren(chrome(ctx).side);
    main.replaceChildren(view);
    if (focusMain) main.focus();
  };
  store.subscribe(() => paint());
  window.addEventListener('hashchange', () => paint(true));
  paint();
  const column = (id) => groupByColumn(store.state.boards.find((b) => b.id === board.id), store.state.tasks).get(id).map((x) => x.title);
  return { store, space, board, t, column };
}
const itemOf = (task, over = {}) => ({ id: task.id, title: task.title, boardId: task.boardId, boardName: 'Plan', doneColumnId: 'done', ...over });

// ---------------------------------------------------------------- tick
test('tick: moves to the done column, focus goes to the next tick, Undo brings it back focused', async () => {
  const { t, column } = await mount(['A', 'B']);
  await click(button('Mark done: A'));
  assert.deepEqual([column('todo'), column('done')], [['B'], ['A']]);
  assert.match(toastText(), /^Done: A/);
  assert.equal(focused(), `tick-${t.B.id}`);
  await undo();
  assert.deepEqual(column('todo'), ['A', 'B']);
  assert.equal(focused(), `tick-${t.A.id}`);
});

test('tick: several undone in any order go back to the original order', async () => {
  for (const [ticks, undos] of [['AB', 'AB'], ['AB', 'BA'], ['BA', 'AB'], ['BA', 'BA'], ['CBA', 'BAC'], ['ABC', 'CAB']]) {
    const { column } = await mount(['A', 'B', 'C']);
    const back = {};
    for (const x of ticks) { await click(button(`Mark done: ${x}`)); back[x] = all('.toast-action').at(-1); }
    for (const x of undos) await click(back[x]);
    assert.deepEqual(column('todo'), ['A', 'B', 'C'], `ticked ${ticks}, undone ${undos}`);
  }
});

test('tick: a board without a done column says why and changes nothing', async () => {
  const { store, board, column } = await mount(['A']);
  await store.updateBoard(board.id, { columns: DEFAULT_COLUMNS().map((c) => ({ ...c, done: false })) });
  await click(button('Mark done: A'));
  assert.match(toastText(), /no column marked as done/);
  assert.deepEqual(column('todo'), ['A']);
});

test('tick: a task already done elsewhere is not moved again', async () => {
  const { store, t, column } = await mount(['A', 'B']);
  for (const x of ['A', 'B']) await store.moveTask(t[x].id, { columnId: 'done' });
  await completeTask(store, itemOf(t.A), 'main'); // a stale row
  assert.deepEqual(column('done'), ['A', 'B']);
  assert.match(toastText(), /already done/);
  assert.equal(all('.toast-action').length, 0);
});

test('tick: a deleted task or board only says so', async () => {
  const { store, board, t } = await mount(['A', 'B']);
  await store.deleteTask(t.A.id);
  await completeTask(store, itemOf(t.A), 'main');
  assert.match(toastText(), /no longer here/);
  await store.deleteBoard(board.id);
  await completeTask(store, itemOf(t.B), 'main');
  assert.match(toastText(), /no longer here/);
});

// ---------------------------------------------------------------- archive, delete, stepping aside
test('archiving the board on screen steps to Today; Undo returns to it', async () => {
  const { store, board } = await mount();
  location.hash = `#/todos/${board.id}?view=table`; await settle();
  await setArchived(store, 'boards', board, true); await settle();
  assert.equal(location.hash, '#/todos');
  await undo();
  assert.equal(location.hash, `#/todos/${board.id}?view=table`);
  assert.equal(store.state.boards[0].archived, false);
});

test('archiving another space leaves the screen alone', async () => {
  const { store, board } = await mount();
  const other = await store.addSpace({ name: 'Other' });
  location.hash = `#/todos/${board.id}`; await settle();
  await setArchived(store, 'spaces', other, true); await settle();
  assert.equal(location.hash, `#/todos/${board.id}`);
});

test('Undo after moving on does not pull the user back', async () => {
  const { store, space, board } = await mount();
  location.hash = `#/todos/${board.id}`; await settle();
  await setArchived(store, 'spaces', space, true); await settle();
  location.hash = '#/habits'; await settle();
  const saved = new Promise((r) => { const off = store.subscribe((s) => { if (s.spaces[0].archived === false) { off(); r(); } }); });
  await undo();
  await saved; await settle(); // going back would happen after the write, so look only once it is in
  assert.equal(store.state.spaces[0].archived, false, 'the undo itself still works');
  assert.equal(location.hash, '#/habits');
});

test('delete a space: says what goes with it, Undo restores all, focus on its own control', async () => {
  const { store, space, board } = await mount(['A', 'B']);
  location.hash = `#/todos/${board.id}`; await settle();
  openDeleteSheet(store, 'spaces', space);
  assert.match(document.querySelector('.sheet').textContent, /the 1 board and 2 tasks in it/);
  assert.equal(nameOf(document.activeElement), 'Cancel');
  await click(button('Delete space'));
  assert.equal(location.hash, '#/todos');
  assert.equal(store.state.tasks.length, 0);
  await undo();
  assert.equal(location.hash, `#/todos/${board.id}`);
  assert.equal(store.state.tasks.length, 2);
  assert.equal(focused(), `side-edit-${space.id}`);
});

test('delete a board: Undo returns to it with focus on Edit board', async () => {
  const { board, store } = await mount();
  location.hash = `#/todos/${board.id}`; await settle();
  await click(button('Edit board'));
  await click(button('Delete'));
  await click(button('Delete board'));
  assert.equal(store.state.boards.length, 0);
  await undo();
  assert.equal(nameOf(document.activeElement), 'Edit board');
});

// ---------------------------------------------------------------- navigation
test('navigation: Today is current, then the open board; counts and collapsing', async () => {
  const { board, space } = await mount(['A']);
  const current = () => all('.module-side [aria-current="page"]').map((e) => e.getAttribute('href'));
  assert.deepEqual(current(), ['#/todos']);
  location.hash = `#/todos/${board.id}`; await settle();
  assert.deepEqual(current(), [`#/todos/${board.id}`]);
  assert.match(document.querySelector('.module-side').textContent, /Plan1 open/);
  const toggle = document.querySelector('.todo-toggle');
  assert.equal(toggle.getAttribute('aria-controls'), document.querySelector('.todo-boards').id);
  await click(toggle);
  assert.equal(document.querySelector('.todo-toggle').getAttribute('aria-expanded'), 'false');
  await click(document.querySelector('.todo-toggle'));
  assert.equal(document.querySelector('.todo-toggle').getAttribute('aria-expanded'), 'true');
  assert.ok(button(`New board in ${space.name}`));
});

test('navigation: the phone picker lists the same places and closes before another sheet opens', async () => {
  const { store } = await mount();
  const top = chrome({ store, today: TODAY }).top;
  document.body.append(top);
  await click(top);
  const picker = document.querySelector('.sheet');
  assert.deepEqual(picker.querySelectorAll('a').map((a) => a.getAttribute('href')), all('.module-side a').map((a) => a.getAttribute('href')));
  await click(button('New space', picker));
  assert.equal(all('.sheet').length, 1);
  assert.equal(document.querySelector('.sheet-title').textContent, 'New space');
});

test('navigation: archived things are counted and can be brought back', async () => {
  const { store, space } = await mount();
  await store.updateSpace(space.id, { archived: true }); await settle();
  await click(button('Archived (1)'));
  await click(button('Unarchive Garden'));
  assert.equal(store.state.spaces[0].archived, false);
  assert.equal(button('Archived (1)'), undefined);
});

// ---------------------------------------------------------------- sheets
test('space sheet: renaming from the sidebar keeps focus on that space’s edit button', async () => {
  const { space, store } = await mount();
  await click(button('Edit space: Garden'));
  document.querySelector('.sheet input').value = 'Allotment';
  await submit();
  assert.equal(store.state.spaces[0].name, 'Allotment');
  assert.equal(nameOf(document.activeElement), 'Edit space: Allotment');
  assert.equal(focused(), `side-edit-${space.id}`);
});

test('space sheet: a preset only fills the form; a taken name is refused in place', async () => {
  const { store } = await mount();
  openSpaceSheet(store, null, { name: 'garden', icon: 'leaf', color: 'pink' });
  const input = document.querySelector('.sheet input');
  assert.equal(input.value, 'garden');
  assert.equal(input.getAttribute('maxlength'), '40');
  assert.equal(store.state.spaces.length, 1);
  await submit();
  assert.match(document.querySelector('.form-error').textContent, /already have a space called “Garden”/);
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  input.value = 'Shed';
  await submit();
  assert.deepEqual(store.state.spaces.map((s) => [s.name, s.icon, s.color]).at(-1), ['Shed', 'leaf', 'pink']);
});

test('board sheet: a new board opens; an empty name is refused; demo spaces are marked', async () => {
  const { store, space } = await mount();
  await store.loadDemo(TODAY);
  openBoardSheet(store, null, space.id);
  assert.ok(document.querySelector('.sheet select').querySelectorAll('option').some((o) => o.textContent === 'Demo space (demo)'));
  await submit();
  assert.match(document.querySelector('.form-error').textContent, /Give the board a name/);
  document.querySelector('.sheet input').value = 'Seeds';
  await submit();
  const made = store.state.boards.find((b) => b.name === 'Seeds');
  assert.equal(made.spaceId, space.id);
  assert.equal(location.hash, `#/todos/${made.id}`);
  assert.equal(focused(), 'main');
});

test('board sheet: an existing real board is not offered the demo space', async () => {
  const { store, board } = await mount();
  await store.loadDemo(TODAY);
  openBoardSheet(store, board);
  assert.deepEqual(document.querySelector('.sheet select').querySelectorAll('option').map((o) => o.textContent), ['Garden']);
});

test('toasts shorten long names and can wrap an unbroken one', async () => {
  const { store, space } = await mount();
  const long = `${LONG}${'y'.repeat(20)}`; // 60, the board limit
  openBoardSheet(store, null, space.id);
  document.querySelector('.sheet input').value = long;
  await submit();
  assert.match(toastText(), /^Added x+y*…$/);
  openBoardSheet(store, store.state.boards.find((b) => b.name === long));
  await submit();
  assert.match(toastText(), /^Saved x+y*…$/);
  const css = readFileSync(new URL('../css/sheet.css', import.meta.url), 'utf8');
  assert.match(css, /\.toast \{[^}]*overflow-wrap: anywhere/);
});
