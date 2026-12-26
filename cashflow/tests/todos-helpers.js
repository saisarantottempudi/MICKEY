// Shared by board-ui.test.js and task-sheet-ui.test.js (not a test file itself): the to-dos screens on the
// fake document with the real store. mount() does what js/app.js does around a view.
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { FakeNode, installFakeDom, ev } from './fake-dom.js';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';
import { createRenderGate } from '../js/render-gate.js';

const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => { const t = realTimeout(fn, ms, ...a); if (ms > 1000) t.unref(); return t; }; // toasts
installFakeDom();
const view = await import('../js/ui/todos.js');

export const TODAY = '2026-05-20';
export const settle = (ms = 80) => new Promise((r) => realTimeout(r, ms));
export const nameOf = (e) => e.getAttribute('aria-label') || e.textContent.trim();
export const all = (sel, root = document) => root.querySelectorAll(sel);
export const $ = (sel, root = document) => root.querySelector(sel);
export const byId = (id) => document.getElementById(id);
export const sheet = () => all('.sheet').at(-1);
export const button = (name, root = document) => all('button', root).find((e) => nameOf(e) === name);
export const toastText = () => all('.toast').at(-1)?.textContent ?? '';
export const said = () => $('.announcer')?.textContent ?? '';
export async function click(el) { assert.ok(el, 'nothing to click'); el.focus(); el.dispatchEvent(ev('click', { bubbling: true })); await settle(); }
export async function key(k) { const e = ev('keydown', { key: k, bubbling: true }); document.activeElement.dispatchEvent(e); await settle(); return e; }
export const escape = async () => { document.dispatchEvent(ev('keydown', { key: 'Escape' })); await settle(); };
export const type = (el, v) => { assert.ok(el, 'nothing to type into'); el.value = v; el.dispatchEvent(ev('input', { bubbling: true })); };
export const field = (label, root = sheet()) => { const l = all('label', root).find((x) => x.textContent.startsWith(label)); return l && byId(l.getAttribute('for')); };
export const submit = async () => { $('form', sheet()).dispatchEvent(ev('submit')); await settle(); };
export const undo = () => click(all('.toast-action').at(-1));

let n = 0;
let leave = () => {};
// One document for the whole file: js/ui/dom.js listens for Escape on the document it first saw.
export async function mount(titles = ['A', 'B', 'C'], { view: v = 'board', boardOver = {}, tasks = {} } = {}) {
  leave();
  window.dispatchEvent(new Event('hashchange')); // closes what the last test left open
  document.body.replaceChildren();
  let hash = '#/todos';
  Object.defineProperty(globalThis, 'location', { configurable: true, value: {
    get hash() { return hash; },
    set hash(x) { if (x === hash) return; hash = x; realTimeout(() => window.dispatchEvent(new Event('hashchange')), 0); },
  } });
  const store = await createStore(await openDb(`board-ui-${++n}`));
  const space = await store.addSpace({ name: 'Garden' });
  const board = await store.addBoard({ spaceId: space.id, name: 'Plan', labels: [{ id: 'quick', name: 'Quick', color: 'green' }, { id: 'wait', name: 'Waiting', color: 'red' }], ...boardOver });
  const t = {};
  for (const title of titles) t[title] = await store.addTask({ boardId: board.id, title, ...tasks[title] });
  hash = `#/todos/${board.id}${v === 'board' ? '' : `?view=${v}`}`;
  const main = new FakeNode('main'); main.setAttribute('id', 'main');
  document.body.append(main);
  const ctx = { store, today: TODAY };
  let paints = 0;
  const render = createRenderGate({
    route: () => 'todos', isLocked: () => false, loadView: async () => view, onError: (e) => { throw e; },
    commit: (_n, _m, { focus } = {}) => { // as js/app.js: focus stays on the control with the same id
      const was = document.activeElement?.id;
      main.replaceChildren(view.render(ctx));
      paints += 1;
      if (focus) main.focus(); else if (was) byId(was)?.focus();
    },
  });
  store.subscribe(() => render());
  const onHash = () => render({ focus: true });
  window.addEventListener('hashchange', onHash);
  leave = () => window.removeEventListener('hashchange', onHash);
  await render(); await settle();
  const column = (id) => store.listTasks(board.id).filter((x) => x.columnId === id).map((x) => x.title);
  const shown = (id) => all('[data-task]', all('[data-column]').find((l) => l.getAttribute('data-column') === id)).map((c) => $('.task-title', c).textContent);
  const task = (title) => store.listTasks(board.id).find((x) => x.title === title);
  return { store, space, board, t, ctx, column, shown, task, paints: () => paints };
}
