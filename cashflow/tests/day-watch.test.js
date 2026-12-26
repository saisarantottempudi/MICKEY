// A new day while the app stays open: one redraw, and writes that go to the day it is now.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom, FakeNode, ev } from './fake-dom.js';
import { fakeEnv } from './sync-helpers.js';
import { openDb } from '../js/db.js';
import { createStore } from '../js/store.js';
import { createRenderGate } from '../js/render-gate.js';
import { today } from '../js/format.js';

const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => { const t = realTimeout(fn, ms, ...a); if (ms > 1000) t.unref(); return t; }; // toasts
installFakeDom();
const { createDayWatch, msToMidnight } = await import('../js/day-watch.js').catch(() => ({}));
const habits = await import('../js/ui/habits.js');
const { openHabitDetail } = await import('../js/ui/habit-detail.js');
const { openAddEntry } = await import('../js/ui/add-entry.js');
const { openSheet } = await import('../js/ui/dom.js');

const settle = (ms = 60) => new Promise((r) => realTimeout(r, ms));
const at = (d, h, m = 0, s = 0) => new Date(2026, 4, d, h, m, s); // local time, May 2026
const clockTo = (t, date) => { try { t.mock.timers.setTime(date.getTime()); } catch { t.mock.timers.enable({ apis: ['Date'], now: date }); } };
let n = 0;
const freshStore = async () => createStore(await openDb(`day-${++n}`));
const click = async (el) => { assert.ok(el, 'there is something to click'); el.dispatchEvent(ev('click', { bubbling: true })); await settle(); };
const button = (name, root = document.body) => root.querySelectorAll('button').find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
const daily = { icon: 'walk', kind: 'manual', schedule: { type: 'daily' }, startDate: '2026-05-01' };

function watch(day) {
  const r = { day, renders: 0, env: fakeEnv(), now: at(20, 23, 50) };
  const { win, doc, setTimeout, clearTimeout, setInterval } = r.env;
  r.w = createDayWatch({ render: () => { r.renders++; }, today: () => r.day, now: () => r.now, win, doc, setTimeout, clearTimeout, setInterval });
  r.w.seen(day);
  r.w.start();
  r.back = () => doc.dispatchEvent(new Event('visibilitychange'));
  return r;
}

test('a new day redraws once, whichever of return, back/forward cache, midnight timer or minute check sees it first', () => {
  for (const how of ['back', 'pageshow', 'midnight', 'minute']) {
    const r = watch('2026-05-20');
    const go = { back: r.back, pageshow: () => r.env.win.dispatchEvent(new Event('pageshow')), midnight: () => r.env.fire(msToMidnight(at(20, 23, 50))), minute: () => r.env.fire(60000) };
    go[how]();
    assert.equal(r.renders, 0, `${how}: the same day`);
    r.day = '2026-05-21';
    r.now = at(21, 0, 0, 1);
    if (how === 'midnight') r.env.fire(msToMidnight(at(20, 23, 50))); else go[how]();
    assert.equal(r.renders, 1, how);
    r.back(); r.env.fire(60000); r.env.win.dispatchEvent(new Event('pageshow'));
    assert.equal(r.renders, 1, `${how}: once`);
  }
});

test('hidden is not a return, and a render that already showed the new day is not repeated', () => {
  const r = watch('2026-05-20');
  r.day = '2026-05-21';
  r.env.doc.visibilityState = 'hidden'; r.back();
  assert.equal(r.renders, 0);
  r.w.seen('2026-05-21');
  r.env.doc.visibilityState = 'visible'; r.back();
  assert.equal(r.renders, 0);
});

test('the midnight timer is set again for every next midnight, never two at a time', () => {
  assert.equal(msToMidnight(at(20, 23, 59, 59)), 1000);
  const r = watch('2026-05-20');
  const waits = () => [...r.env.timers.values()].filter((t) => !t.repeat).map((t) => t.ms);
  assert.deepEqual(waits(), [10 * 60000]);
  r.day = '2026-05-21'; r.now = at(21, 0, 0);
  r.env.fire(10 * 60000);
  assert.deepEqual(waits(), [msToMidnight(at(21, 0, 0))]);
  r.back(); r.back();
  assert.equal(waits().length, 1);
});

test('a new day under an open sheet: the page follows, the sheet and what was typed in it stay', async (t) => {
  clockTo(t, at(20, 23, 50));
  document.body.replaceChildren();
  const store = await freshStore();
  await store.addHabit({ name: 'Walk', ...daily });
  const main = new FakeNode('main'); main.setAttribute('id', 'main'); document.body.append(main);
  const env = fakeEnv();
  let w;
  const shown = [];
  const render = createRenderGate({ route: () => 'habits', isLocked: () => false, loadView: async () => habits, onError: (e) => { throw e; },
    commit: () => { w.seen(today()); shown.push(today()); main.replaceChildren(habits.render({ store, today: today() })); } });
  w = createDayWatch({ render: () => render(), win: env.win, doc: env.doc, setTimeout: env.setTimeout, clearTimeout: env.clearTimeout, setInterval: env.setInterval });
  await render(); w.start();
  const draft = new FakeNode('input');
  const close = openSheet(draft, { title: 'Draft' });
  draft.value = 'half typed';
  clockTo(t, at(21, 8, 50));
  env.doc.dispatchEvent(new Event('visibilitychange')); await settle();
  assert.deepEqual(shown, ['2026-05-20', '2026-05-21']);
  assert.ok(document.contains(draft));
  assert.equal(document.querySelector('.sheet input').value, 'half typed');
  close();
});

test('ticking on a page still showing yesterday counts for today, and Undo takes that back', async (t) => {
  clockTo(t, at(20, 12));
  document.body.replaceChildren();
  const store = await freshStore();
  const walk = await store.addHabit({ name: 'Walk', ...daily });
  await store.setHabitDone(walk.id, '2026-05-20', true);
  const page = habits.render({ store, today: '2026-05-20' });
  document.body.append(page);
  clockTo(t, at(21, 8, 50));
  const days = () => store.state.habitLogs.filter((l) => !l.deletedAt).map((l) => l.date).sort();
  await click(button('Done today: Walk', page));
  assert.deepEqual(days(), ['2026-05-20', '2026-05-21'], 'yesterday’s tick is left alone');
  clockTo(t, at(22, 0, 1));
  await click(document.querySelectorAll('.toast-action').at(-1));
  assert.deepEqual(days(), ['2026-05-20']);
});

test('a habit’s details opened before midnight show and take the new day after it', async (t) => {
  clockTo(t, at(20, 23, 59));
  document.body.replaceChildren();
  const store = await freshStore();
  const walk = await store.addHabit({ name: 'Walk', ...daily });
  const opener = new FakeNode('button'); opener.setAttribute('aria-label', 'Walk'); document.body.append(opener); opener.focus();
  openHabitDetail(store, walk);
  clockTo(t, at(21, 0, 1));
  await store.updateHabit(walk.id, { name: 'Walk far' }); await settle();
  const day = document.querySelectorAll('.day-btn').find((b) => b.dataset.date === '2026-05-21');
  await click(day);
  assert.deepEqual(store.state.habitLogs.map((l) => l.date), ['2026-05-21']);
  window.dispatchEvent(new Event('hashchange'));
});

test('an Add sheet left open over midnight saves Today as the day it is now, and a date typed in as typed', async (t) => {
  for (const [how, want] of [['default', '2026-05-21'], ['yesterday', '2026-05-20'], ['typed', '2026-05-20']]) {
    clockTo(t, at(20, 23, 55));
    installFakeDomBody();
    const store = await freshStore();
    await store.addAccount({ name: 'Cash', type: 'cash', currency: 'GBP', openingBalance: 0 });
    openAddEntry(store);
    const form = document.querySelector('.sheet form');
    const input = (type) => form.querySelectorAll('input').find((i) => i.getAttribute('type') === type);
    input('text').value = '5';
    if (how === 'yesterday') await click(form.querySelectorAll('button').find((b) => b.textContent === 'Yesterday'));
    if (how === 'typed') { input('date').value = '2026-05-20'; input('date').dispatchEvent(ev('input')); }
    clockTo(t, at(21, 0, 5));
    form.dispatchEvent(ev('submit')); await settle();
    assert.deepEqual(store.state.entries.map((e) => e.date), [want], how);
    window.dispatchEvent(new Event('hashchange'));
  }
});
function installFakeDomBody() { document.body.replaceChildren(); }
