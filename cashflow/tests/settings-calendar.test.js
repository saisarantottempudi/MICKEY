// Settings > Calendar: what each state offers, and the sheets that show a link once, replace it or end it.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom, FakeNode } from './fake-dom.js';
import { SyncError } from '../js/supabase-lite.js';
import { calendarLinkVm, LIMITS } from '../js/ui/calendar-link-vm.js';

const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => { const t = realTimeout(fn, ms, ...a); if (ms > 1000) t.unref(); return t; }; // toasts
let selected = 0;
FakeNode.prototype.select = function select() { selected++; };
let dom = installFakeDom();
const { calendarSection, forgetFeed } = await import('../js/ui/settings-calendar.js');

const TOKEN = 'T'.repeat(43);
const URL1 = `https://abcdefgh.supabase.co/functions/v1/calendar-feed?t=${TOKEN}`;
const AT = '2026-05-20T10:00:00.000Z';
const tick = () => new Promise((r) => realTimeout(r, 5));
const nav = (over) => Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, clipboard: { writeText: async (t) => { copied.push(t); } }, ...over }, configurable: true });
let copied = [];
let ctx; let feed;

/** An API double: calls are recorded; fail.<method> makes the next ones reject. */
function fakeFeed(row = null) {
  const f = { calls: [], row, fail: {}, uid: 'u1', userId: () => f.uid, hold: null };
  const op = (name, fn) => async (...a) => { f.calls.push(name); if (f.hold) await f.hold; if (f.fail[name]) throw f.fail[name]; return fn(...a); };
  f.status = op('status', () => f.row);
  f.create = op('create', ({ includeNotes }) => { f.row = { createdAt: AT, includeNotes }; return { url: URL1, row: f.row }; });
  f.regenerate = op('regenerate', () => { f.row = { ...f.row, createdAt: AT }; return { url: URL1, row: f.row }; });
  f.setNotes = op('setNotes', (v) => (f.row &&= { ...f.row, includeNotes: v }));
  f.revoke = op('revoke', () => { f.row = null; });
  return f;
}
const SIGNED_IN = { signedIn: true, pendingMerge: false, online: true };
const mount = async (row, over = {}) => {
  feed = fakeFeed(row);
  ctx = { feed, sync: { info: () => ({ ...SIGNED_IN, signedIn: !!feed.uid }), syncNow: async () => { ctx.synced = true; } }, syncConfig: { ok: true }, ...over };
  document.body.append(Object.assign(new FakeNode('main'), { attrs: { id: 'main', tabindex: '-1' } }));
  await redraw();
};
const redraw = async () => { document.getElementById('main').replaceChildren(calendarSection(ctx)); await tick(); };
const text = () => document.getElementById('calendar-link').textContent;
const sheet = () => document.querySelector('.sheet');
const button = (label, root = document.body) => root.querySelectorAll('button').find((b) => (b.getAttribute('aria-label') ?? b.textContent).startsWith(label));
const click = async (el) => { assert.ok(el, 'there is something to click'); el.focus(); el.dispatchEvent(new Event('click', { cancelable: true })); await tick(); };
const toasts = () => document.querySelectorAll('.toast').map((t) => t.textContent).join('\n');

beforeEach(() => { dom = installFakeDom(); copied = []; selected = 0; nav(); forgetFeed(); });

// ---------------------------------------------------------------- view-model
test('states: what is offered in each, and never a link without sync', () => {
  const vm = (o) => calendarLinkVm({ syncConfig: { ok: true }, info: SIGNED_IN, known: null, online: true, ...o });
  const ready = (row) => ({ status: 'ready', row });
  const all = {
    off: vm({ syncConfig: { ok: false, reason: 'unset' }, info: null }),
    invalid: vm({ syncConfig: { ok: false, reason: 'invalid' }, info: null }),
    starting: vm({ info: null }),
    signedOut: vm({ info: { signedIn: false } }),
    merge: vm({ info: { signedIn: false, pendingMerge: true } }),
    checking: vm({}),
    loading: vm({ known: { status: 'loading' } }),
    offline: vm({ online: false }),
    none: vm({ known: ready(null) }),
    exists: vm({ known: ready({ createdAt: AT, includeNotes: false }) }),
    schema: vm({ known: { status: 'error', error: new SyncError('schema', 'x', 404) } }),
    unreachable: vm({ known: { status: 'error', error: new SyncError('network', 'x') } }),
  };
  assert.deepEqual(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, [v.state, v.actions]])), {
    off: ['off', []], invalid: ['off', []], starting: ['starting', []], signedOut: ['signed-out', []], merge: ['merge', []],
    checking: ['checking', []], loading: ['checking', []], offline: ['offline', ['retry']],
    none: ['none', ['create']], exists: ['exists', ['notes', 'regenerate', 'revoke']], schema: ['error', ['retry']],
    unreachable: ['error', ['retry', 'revoke']],
  });
  for (const k of ['off', 'signedOut', 'merge']) assert.equal(all[k].fallback, true, `${k} points to Download .ics`);
  assert.match(all.off.value, /sync/i);
  assert.match(all.exists.title, /A link exists/);
  assert.match(all.exists.value, new RegExp(`Created ${new Date(AT).getDate()} May 2026.*can’t be shown again`, 's'), 'the day it was here');
  assert.match(all.schema.value, /supabase\/schema\.sql/);
  assert.match(vm({ known: ready({ createdAt: 'junk', includeNotes: false }) }).value, /can’t be shown again/, 'an odd date is left out');
  assert.doesNotMatch(vm({ known: ready({ createdAt: 'junk' }) }).value, /Invalid|NaN|undefined/);
});

test('the limits are all said', () => {
  const said = LIMITS.join('\n');
  assert.match(said, /People with access to that project may be able to see them/);
  assert.doesNotMatch(said, /\bonly people\b/i, 'no promise about who can read another service’s logs');
  for (const re of [/request logs may record the full (link )?address/, /one way|one-way/i, /15 minutes.*longer/s, /[Aa]nyone.*link/, /function/, /PIN/, /sign out|erase/]) assert.match(said, re);
});

// ---------------------------------------------------------------- section
test('sync off or signed out: explained, nothing to press, nothing asked of the server', async () => {
  await mount(null, { sync: null, feed: null, syncConfig: { ok: false, reason: 'unset' } });
  assert.match(text(), /needs sync.*Download \.ics/s);
  assert.equal(document.querySelectorAll('#calendar-link button').length, 0);
  await mount(null);
  feed.uid = null; feed.calls = []; await redraw();
  assert.match(text(), /Sign in/);
  assert.deepEqual([document.querySelectorAll('#calendar-link button').length, feed.calls], [0, []]);
});

test('create: the address is shown once, with Copy and Open in Calendar, and kept nowhere', async () => {
  await mount(null);
  await redraw(); await redraw();
  assert.deepEqual(feed.calls, ['status'], 'asked once, not on every redraw');
  await click(button('Create calendar link'));
  const notes = sheet().querySelector('input');
  assert.equal(notes.checked ?? false, false, 'notes are off to begin with');
  assert.match(sheet().textContent, /Include notes.*can read/s);
  await click(button('Create link', sheet()));
  const field = sheet().querySelector('.link-field');
  assert.equal(field.value, URL1);
  assert.equal(field.getAttribute('readonly'), '');
  assert.match(sheet().textContent, /only this once|shown once/i);
  const open = sheet().querySelectorAll('a').find((a) => /Open in Calendar/.test(a.textContent));
  assert.equal(open.getAttribute('href'), URL1.replace('https:', 'webcal:'));
  assert.ok(sheet().contains(document.activeElement), 'focus stays in the sheet');
  await click(button('Copy', sheet()));
  assert.deepEqual(copied, [URL1]);
  assert.match(sheet().textContent, /Copied/);

  await click(button('Done', sheet()));
  assert.equal(sheet(), null);
  assert.deepEqual([field.value, open.getAttribute('href')], ['', null], 'wiped when the sheet closes');
  assert.match(text(), /A link exists/);
  await redraw();
  const attrs = [...document.documentElement.walk()].flatMap((x) => [x.text, x.value, ...Object.values(x.attrs)]).join(' ');
  assert.ok(!attrs.includes(TOKEN));
  assert.ok(!document.documentElement.textContent.includes(TOKEN));
});

test('create with notes, pressed twice while it is working: one request', async () => {
  await mount(null);
  await click(button('Create calendar link'));
  sheet().querySelector('input').checked = true;
  let go; feed.hold = new Promise((r) => { go = r; });
  const b = button('Create link', sheet());
  await click(b); await click(b);
  document.querySelector('.sheet-scrim').dispatchEvent(new Event('click'));
  assert.ok(sheet(), 'stays open while the link is being made');
  go(); feed.hold = null; await tick();
  assert.deepEqual([feed.calls.filter((c) => c === 'create').length, feed.row.includeNotes], [1, true]);
  assert.equal(sheet().querySelector('.link-field').value, URL1);
});

test('leaving the page while a link is being made: said so, because it was never shown', async () => {
  await mount(null);
  await click(button('Create calendar link'));
  let go; feed.hold = new Promise((r) => { go = r; });
  await click(button('Create link', sheet()));
  dom.window.dispatchEvent(new Event('hashchange'));
  go(); feed.hold = null; await tick();
  assert.equal(sheet(), null);
  assert.match(toasts(), /Regenerate/);
  assert.ok(!document.documentElement.textContent.includes(TOKEN));
});

test('Copy without clipboard access selects the address and says how to copy it', async () => {
  for (const clipboard of [undefined, { writeText: async () => { throw new Error('denied'); } }]) {
    dom = installFakeDom(); forgetFeed(); selected = 0;
    await mount(null);
    await click(button('Create calendar link'));
    await click(button('Create link', sheet()));
    nav({ clipboard });
    await click(button('Copy', sheet()));
    assert.ok(selected >= 1);
    assert.equal(document.activeElement, sheet().querySelector('.link-field'));
    assert.match(sheet().textContent, /selected/i);
    assert.doesNotMatch(sheet().textContent, /Copied/);
  }
});

test('create failures stay in the sheet, in plain words, and can be tried again', async () => {
  for (const [e, want] of [[new SyncError('schema', 'x', 404), /schema\.sql/], [new SyncError('network', 'x'), /reach/], [new Error('x'), /Try again/]]) {
    dom = installFakeDom(); forgetFeed();
    await mount(null);
    await click(button('Create calendar link'));
    feed.fail.create = e;
    await click(button('Create link', sheet()));
    assert.match(sheet().textContent, want);
    feed.fail = {};
    await click(button('Create link', sheet()));
    assert.equal(sheet().querySelector('.link-field').value, URL1);
  }
});

test('offline: nothing is sent', async () => {
  await mount(null);
  await click(button('Create calendar link'));
  nav({ onLine: false });
  await click(button('Create link', sheet()));
  assert.match(sheet().textContent, /offline/i);
  assert.ok(!feed.calls.includes('create'));
});

test('a link made on another device meanwhile: not replaced, and the page catches up', async () => {
  await mount(null);
  await click(button('Create calendar link'));
  feed.fail.create = new SyncError('server', 'x', 409);
  feed.row = { createdAt: AT, includeNotes: true };
  await click(button('Create link', sheet()));
  assert.match(sheet().textContent, /already/);
  assert.match(text(), /A link exists/);
});

test('an expired session: the sheet says so and sync is told', async () => {
  await mount(null);
  await click(button('Create calendar link'));
  feed.fail.create = new SyncError('session', 'x', 401);
  await click(button('Create link', sheet()));
  assert.match(sheet().textContent, /Sign in again/);
  assert.equal(ctx.synced, true);
});

test('regenerate and revoke ask first; Cancel has the focus and changes nothing', async () => {
  for (const [label, method, warn] of [['Regenerate link', 'regenerate', /old (link|address) stops working/i], ['Revoke link', 'revoke', /stops working/i]]) {
    dom = installFakeDom(); forgetFeed();
    await mount({ createdAt: AT, includeNotes: false });
    await click(button(label));
    assert.match(sheet().textContent, warn);
    assert.equal(document.activeElement.textContent, 'Cancel');
    assert.ok(!feed.calls.includes(method));
    await click(button('Cancel', sheet()));
    assert.deepEqual([sheet(), feed.calls], [null, ['status']]);
    await click(button(label));
    const yes = sheet().querySelector('.btn-danger');
    yes.dispatchEvent(new Event('click')); yes.dispatchEvent(new Event('click')); await tick();
    assert.equal(feed.calls.filter((c) => c === method).length, 1);
    if (method === 'revoke') { assert.equal(sheet(), null); assert.match(text(), /No calendar link/); assert.match(toasts(), /revoked/i); }
    else { assert.equal(sheet().querySelector('.link-field').value, URL1); assert.match(text(), /A link exists/); }
  }
});

test('Include notes on an existing link: saved, or put back with a reason', async () => {
  await mount({ createdAt: AT, includeNotes: false });
  const box = () => document.querySelector('#calendar-link input');
  const flip = async (v) => { box().checked = v; box().dispatchEvent(new Event('change')); await tick(); };
  assert.equal(box().getAttribute('checked'), null);
  assert.match(text(), /Anyone.*can read/s);
  await flip(true);
  assert.deepEqual([feed.row.includeNotes, box().getAttribute('checked')], [true, '']);
  feed.fail.setNotes = new SyncError('network', 'x');
  await flip(false);
  assert.equal(box().getAttribute('checked'), '', 'still on, as on the server');
  assert.match(toasts(), /reach/);
  feed.fail = {}; feed.row = null;
  await flip(false);
  assert.match(text(), /No calendar link/, 'revoked on another device');
});

test('Include notes: a lost reply never leaves the box saying private while the link serves notes', async () => {
  const box = () => document.querySelector('#calendar-link input');
  await mount({ createdAt: AT, includeNotes: false });
  const { setNotes } = feed;
  feed.setNotes = async (v) => { await setNotes(v); throw new SyncError('network', 'x'); }; // saved, reply lost
  let go; const status = feed.status;
  feed.status = async () => { await new Promise((r) => { go = r; }); return status(); };
  box().checked = true; box().dispatchEvent(new Event('change')); await tick();
  assert.equal(box(), null, 'not known: no box');
  assert.match(text(), /Checking/);
  go(); await tick();
  assert.equal(box().getAttribute('checked'), '', 'on, as on the server');
  // The server can't be asked either: still nothing that says off.
  feed.status = async () => { throw new SyncError('network', 'x'); };
  box().checked = false; box().dispatchEvent(new Event('change')); await tick();
  assert.equal(box(), null);
  assert.match(text(), /Couldn’t check/);
});

test('Regenerate and create show the notes choice the server has, not the one remembered here', async () => {
  const box = () => document.querySelector('#calendar-link input');
  await mount({ createdAt: AT, includeNotes: false });
  feed.row = { ...feed.row, includeNotes: true }; // turned on from another device
  await click(button('Regenerate link'));
  await click(sheet().querySelector('.btn-danger'));
  assert.equal(sheet().querySelector('.link-field').value, URL1);
  assert.equal(box().getAttribute('checked'), '');
  dom = installFakeDom(); forgetFeed();
  await mount(null);
  await click(button('Create calendar link'));
  feed.create = async () => ({ url: URL1, row: { createdAt: AT, includeNotes: true } });
  await click(button('Create link', sheet()));
  assert.equal(box().getAttribute('checked'), '');
});

test('while the notes choice is being saved, looked up again or can’t be, the box says neither on nor off', async () => {
  const box = () => document.querySelector('#calendar-link input');
  const vm = (o) => calendarLinkVm({ syncConfig: { ok: true }, info: SIGNED_IN, online: true, known: { status: 'ready', row: { createdAt: AT, includeNotes: false } }, ...o }).notes;
  assert.deepEqual([vm({}), vm({ online: false }), vm({ saving: true }), vm({ known: { status: 'ready', checking: true, row: { includeNotes: false } } })], [false, null, null, null]);
  await mount({ createdAt: AT, includeNotes: true });
  let go; feed.hold = new Promise((r) => { go = r; });
  box().focus(); box().checked = false; box().dispatchEvent(new Event('change')); await tick();
  assert.equal(box().indeterminate, true);
  assert.equal(document.activeElement, box(), 'focus stays');
  box().checked = true; box().dispatchEvent(new Event('change')); await tick();
  assert.equal(box().indeterminate, true);
  assert.equal(feed.calls.filter((c) => c === 'setNotes').length, 1, 'one change at a time');
  assert.match(toasts(), /Waiting for the server/, 'said, not silently ignored');
  go(); feed.hold = null; await tick();
  assert.deepEqual([box().indeterminate ?? false, box().getAttribute('checked')], [false, null]);
});

test('a reply that arrives after another account signed in is not shown as theirs', async () => {
  await mount({ createdAt: AT, includeNotes: false });
  const box = () => document.querySelector('#calendar-link input');
  let go; feed.hold = new Promise((r) => { go = r; });
  box().checked = true; box().dispatchEvent(new Event('change')); await tick();
  feed.uid = 'u2'; feed.hold = null; feed.setNotes = null; const mine = feed.row; feed.row = null;
  await redraw();
  assert.match(text(), /No calendar link/);
  feed.row = mine; go(); await tick();
  assert.match(text(), /No calendar link/);
  assert.equal(toasts(), '', 'nor is anything said about it');
});

test('the link sheet: copying the https address is the way, opening the calendar app only a shortcut', async () => {
  await mount(null);
  await click(button('Create calendar link'));
  await click(button('Create link', sheet()));
  const words = sheet().textContent;
  assert.match(words, /Copy link.*paste/s);
  assert.match(words, /Open in Calendar is a shortcut.*may.*http/s);
  assert.ok(button('Copy link', sheet()).classList.contains('btn-primary'));
  assert.equal(document.activeElement.textContent, 'Copy link');
  assert.ok(!sheet().querySelectorAll('a').some((a) => a.classList.contains('btn-primary')));
});

test('a failed check can be repeated; another account starts afresh', async () => {
  feed = null;
  await mount({ createdAt: AT, includeNotes: false });
  forgetFeed(); feed.fail.status = new SyncError('schema', 'x', 404);
  await redraw();
  assert.match(text(), /schema\.sql/);
  feed.fail = {};
  let go; feed.hold = new Promise((r) => { go = r; });
  await click(button('Check again'));
  assert.equal(document.activeElement.id, 'calendar-link', 'focus waits in the section');
  go(); feed.hold = null; await tick();
  assert.match(text(), /A link exists/);
  assert.equal(document.activeElement.id, 'cal-link-regenerate');
  feed.uid = 'u2'; feed.row = null;
  await redraw();
  assert.match(text(), /No calendar link/);
});

test('while the link can’t be checked it can still be revoked, after asking; nothing else is offered', async () => {
  await mount({ createdAt: AT, includeNotes: true });
  forgetFeed(); feed.fail.status = new SyncError('network', 'x');
  await redraw();
  assert.match(text(), /Couldn’t check/);
  assert.deepEqual([button('Regenerate link'), button('Create calendar link'), document.querySelector('#calendar-link input')], [undefined, undefined, null]);
  await click(button('Revoke link'));
  assert.match(sheet().textContent, /couldn’t check whether there is a link/i);
  assert.equal(document.activeElement.textContent, 'Cancel');
  assert.ok(!feed.calls.includes('revoke'), 'not before the answer');
  await click(sheet().querySelector('.btn-danger'));
  assert.deepEqual([feed.calls.filter((c) => c === 'revoke').length, feed.row, sheet()], [1, null, null]);
  assert.match(text(), /No calendar link/);
});

test('a request without an answer gives up after 15 seconds, says so, and a late answer shows no address', async (t) => {
  await mount(null);
  await click(button('Create calendar link'));
  let go; feed.hold = new Promise((r) => { go = r; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await click(button('Create link', sheet()));
  t.mock.timers.tick(14999); await tick();
  assert.match(sheet().textContent, /Creating…/);
  t.mock.timers.tick(1); await tick();
  assert.match(sheet().textContent, /didn’t answer in time.*may have gone through/s);
  assert.equal(button('Create link', sheet())?.getAttribute('aria-disabled'), null, 'can be tried again or closed');
  go(); feed.hold = null; await tick();
  assert.equal(sheet().querySelector('.link-field'), null);
  assert.ok(!document.documentElement.textContent.includes(TOKEN));
  assert.match(text(), /A link exists/, 'the page shows what the server has');
  await click(button('Cancel', sheet()));
  assert.equal(sheet(), null);
});

test('an answer in time leaves no timer that could speak up later', async (t) => {
  await mount(null);
  await click(button('Create calendar link'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await click(button('Create link', sheet()));
  t.mock.timers.tick(60000); await tick();
  assert.equal(sheet().querySelector('.link-field').value, URL1);
  assert.doesNotMatch(sheet().textContent, /in time/);
});
