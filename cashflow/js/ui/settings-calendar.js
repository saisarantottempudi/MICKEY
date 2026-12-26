// Settings > Calendar: make, replace and end the private link that Apple Calendar subscribes to.
// What each state offers is in calendar-link-vm.js, the calls are in js/calendar-feed.js.
//
// The address is on screen once, in the sheet that made it, and nowhere else: no variable of this module
// keeps it, and the sheet wipes its field and link when it closes.
import { h, icon, openSheet, toast } from './dom.js';
import { errorLine, uid } from './entry-sheet-parts.js';
import { calendarLinkVm, LIMITS } from './calendar-link-vm.js';
import { feedMessage, webcalUrl } from '../calendar-feed.js';

const ROOT = 'calendar-link';
const FRESH_MS = 60000; // another device may change the link: look again after this
const GIVE_UP_MS = 15000; // a sheet waits this long for an answer
const OFFLINE = 'You’re offline. Connect to the internet and try again.';

let known = null; // {user, status, row | error, at, checking}: what the server last said (js/ui/calendar-link-vm.js)
let saving = null; // the notes change on its way, if any
/** Forget what is known, as at the start. */
export function forgetFeed() { known = null; saving = null; }

const online = () => navigator.onLine !== false;

export function calendarSection(ctx) {
  const user = ctx.feed?.userId() ?? null;
  if (known && known.user !== user) forgetFeed();
  if (user && online() && known?.status !== 'loading' && !(known && Date.now() - known.at < FRESH_MS)) check(ctx, user);
  return h('div', { id: ROOT, class: 'cal-link', tabindex: '-1' }, rows(ctx));
}

/** Redraw this section only, if it is on the page, keeping the focus where it was. */
function paint(ctx) {
  const root = document.getElementById(ROOT);
  if (!root) return;
  const active = document.activeElement;
  const id = root.contains(active) ? active.id : null;
  root.replaceChildren(...rows(ctx));
  // The control may be gone: then the first one there is, or the section itself while there is none.
  if (id !== null) ((active !== root && document.getElementById(id)) || root.querySelector('button') || root).focus({ preventScroll: true });
}

async function check(ctx, user) {
  const before = known;
  const mine = { user, status: 'loading', at: Date.now() };
  known = before?.status === 'ready' ? { ...before, at: mine.at, checking: true } : mine; // a look again doesn't blank the page
  const asked = known;
  let next;
  try { next = { status: 'ready', row: await ctx.feed.status() }; } catch (error) { next = { status: 'error', error }; }
  if (known !== asked) return; // changed or forgotten meanwhile
  if (next.error) noteProblem(ctx, next.error);
  known = { user, at: Date.now(), ...next };
  paint(ctx);
}

/** row: the link as the server's own reply has it, never what this device assumes. */
function learn(ctx, user, row) {
  if (ctx.feed.userId() !== user) return; // someone else has signed in since
  known = { user, status: 'ready', row, at: Date.now() };
  paint(ctx);
}

/** After a failed change nobody here knows how things are (the reply may be what got lost): ask. */
function askAgain(ctx) {
  known = null;
  const user = ctx.feed.userId();
  if (user && online()) check(ctx, user);
  paint(ctx);
}

/** An expired sign-in is sync's to handle: a sync run notices it and shows Signed out. */
function noteProblem(ctx, error) {
  if (error?.code === 'session') Promise.resolve(ctx.sync?.syncNow?.()).catch(() => {});
}

// ---------------------------------------------------------------- the rows
function info({ title, value, tone }) {
  return h('div', { class: 'set-row is-disabled' },
    h('span', { class: ['set-ico', tone && `is-${tone}`], 'aria-hidden': 'true' }, icon(tone === 'warning' ? 'alert' : 'calendar', { size: 20 })),
    h('span', { class: 'set-text' }, h('span', { class: 'set-title' }, title), h('span', { class: ['set-value', tone === 'warning' && 'warning'] }, value)));
}

function action({ id, ic, title, value, onClick, danger = false, popup = true }) {
  return h('button', { type: 'button', id, class: ['set-row', danger && 'is-danger'], 'aria-haspopup': popup ? 'dialog' : null, onClick },
    h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon(ic, { size: 20 })),
    h('span', { class: 'set-text' }, h('span', { class: 'set-title' }, title), h('span', { class: 'set-value' }, value)),
    popup && h('span', { class: 'set-chev', 'aria-hidden': 'true' }, icon('chevron', { size: 18 })));
}

/** checked: null when the choice isn't known just now: the box then shows neither on nor off. */
function notesChoice({ id, checked = false, onChange }) {
  const input = h('input', { id, type: 'checkbox', checked: checked === true, 'aria-describedby': `${id}-help`, onChange });
  if (checked === null) input.indeterminate = true;
  return { input, box: h('div', { class: 'cal-link-notes' },
    h('label', { class: 'cal-notes', for: id }, input, h('span', null, checked === null ? 'Include notes (waiting for the server)' : 'Include notes')),
    h('p', { id: `${id}-help`, class: 'cal-warn' }, icon('alert', { size: 18 }), h('span', null, 'Anyone who has the link can read your notes while this is on. Leave it off if they are private.'))) };
}

function rows(ctx) {
  const vm = calendarLinkVm({ syncConfig: ctx.syncConfig, info: ctx.sync?.info() ?? null, known, online: online(), saving: saving !== null });
  const can = (what) => vm.actions.includes(what);
  return [
    info(vm),
    can('retry') && action({ id: 'cal-link-retry', ic: 'repeat', title: 'Check again', value: 'Ask your Supabase project about the link.', popup: false, onClick: () => askAgain(ctx) }),
    can('create') && action({ id: 'cal-link-create', ic: 'plus', title: 'Create calendar link', value: 'You’ll see the address once, to copy into your calendar app.', onClick: () => openCreate(ctx) }),
    can('notes') && notesChoice({ id: 'cal-link-notes', checked: vm.notes, onChange: (e) => saveNotes(ctx, e.target) }).box,
    can('regenerate') && action({ id: 'cal-link-regenerate', ic: 'repeat', title: 'Regenerate link', value: 'Get a new address. The old one stops working.', onClick: () => openRegenerate(ctx) }),
    can('revoke') && action({ id: 'cal-link-revoke', ic: 'trash', title: 'Revoke link', value: 'Turn the link off for good.', danger: true, onClick: () => openRevoke(ctx) }),
    (vm.state === 'none' || vm.state === 'exists') && h('div', { class: 'set-note' }, h('p', { id: 'cal-link-limits' }, 'Good to know'), h('ul', { 'aria-labelledby': 'cal-link-limits' }, LIMITS.map((x) => h('li', null, x)))),
  ].filter(Boolean);
}

async function saveNotes(ctx, input) {
  const on = input.checked === true;
  if (saving || known?.checking || !online()) { // one change at a time, and only from a known state
    toast(online() ? 'Waiting for the server. Try again in a moment.' : OFFLINE);
    paint(ctx);
    return;
  }
  const mine = saving = {};
  const user = ctx.feed.userId();
  paint(ctx);
  let row; let problem = null;
  try { row = await ctx.feed.setNotes(on); } catch (e) { problem = e; }
  if (saving !== mine) return; // another account since: nothing here is about its link
  saving = null;
  if (problem) {
    noteProblem(ctx, problem);
    askAgain(ctx);
    toast(feedMessage(problem));
    return;
  }
  learn(ctx, user, row);
  toast(!row ? 'That link was revoked on another device.' : row.includeNotes ? 'Notes are now included in the link' : 'Notes are no longer included');
}

// ---------------------------------------------------------------- the sheets
/**
 * Asks, then runs work(late) once; late() says whether the sheet has stopped waiting for it. A problem is
 * shown in the sheet, which stays open to try again. done(result,
 * {body, setTitle, onWipe}) shows what came of it, or closes the sheet by returning false.
 */
function askSheet(ctx, { title, content, yes, busyText, danger = false, work, done, unseen }) {
  let busy = false;
  let closed = false;
  let close = () => {};
  const wipes = [];
  const err = errorLine(uid('cal-link-err'));
  const go = h('button', { type: 'button', class: ['btn', danger ? 'btn-danger' : 'btn-primary'], onClick: run }, yes);
  const body = h('div', { class: 'confirm' }, content, err.box,
    h('div', { class: 'confirm-actions' }, h('button', { type: 'button', class: 'btn', autofocus: danger, onClick: () => { if (!busy) close(); } }, 'Cancel'), go));
  function setBusy(on) {
    busy = on;
    go.textContent = on ? busyText : yes;
    if (on) go.setAttribute('aria-disabled', 'true'); else go.removeAttribute('aria-disabled');
  }
  async function run() {
    if (busy) return;
    err.clear();
    if (!online()) { err.show(OFFLINE); return; }
    setBusy(true);
    let result;
    let timer;
    let late = false;
    const working = work(() => late);
    const giveUp = new Promise((_, reject) => { timer = setTimeout(() => { late = true; reject(Object.assign(new Error('timeout'), { code: 'timeout' })); }, GIVE_UP_MS); });
    working.then(() => late && askAgain(ctx), () => {}); // what it did shows on the page, never in the sheet
    try { result = await Promise.race([working, giveUp]); } catch (e) {
      clearTimeout(timer);
      setBusy(false);
      noteProblem(ctx, e);
      if (closed) toast(feedMessage(e)); else err.show(feedMessage(e));
      // It may have gone through all the same, or another device was first: show how things really are.
      if (e?.code !== 'schema') askAgain(ctx);
      return;
    }
    clearTimeout(timer);
    setBusy(false);
    if (closed) { if (unseen) toast(unseen, { timeout: 10000 }); return; }
    const setTitle = (t) => { const el = body.closest('.sheet')?.querySelector('.sheet-title'); if (el) el.textContent = t; };
    if (done(result, { body, setTitle, onWipe: (fn) => wipes.push(fn), close: () => close() }) === false) close();
  }
  close = openSheet(body, {
    title,
    guard: () => busy, // the address would be lost
    onClose: () => {
      closed = true;
      for (const wipe of wipes) wipe();
      // What opened the sheet may be gone (no more Create once there is a link).
      if (document.activeElement === document.body) (document.getElementById(ROOT)?.querySelector('button') ?? document.getElementById('main'))?.focus({ preventScroll: true });
    },
  });
}

const UNSEEN = 'A new link was made, but you left before it was shown. Use Regenerate link in Settings to get one you can copy.';

async function newLink(ctx, late, make) {
  const user = ctx.feed.userId();
  const { url, row } = await make();
  if (!late()) learn(ctx, user, row);
  return url;
}

function openCreate(ctx) {
  const notes = notesChoice({ id: uid('cal-link-notes') });
  askSheet(ctx, {
    title: 'Create a calendar link',
    content: [
      h('p', null, 'You get a private address that shows your dated tasks in Apple Calendar: open ones, and done ones for 7 days.'),
      h('p', null, 'Treat it like a password: anyone who has it can read those tasks until you revoke it.'),
      notes.box,
    ],
    yes: 'Create link', busyText: 'Creating…', unseen: UNSEEN,
    work: (late) => newLink(ctx, late, () => ctx.feed.create({ includeNotes: notes.input.checked === true })),
    done: showLink,
  });
}

function openRegenerate(ctx) {
  askSheet(ctx, {
    title: 'Replace your calendar link?', danger: true,
    content: [
      h('p', null, 'You get a new address, and the old link stops working on every device.'),
      h('p', null, 'In Apple Calendar, delete the old subscription and add the new one.'),
    ],
    yes: 'Regenerate link', busyText: 'Regenerating…', unseen: UNSEEN,
    work: (late) => newLink(ctx, late, () => ctx.feed.regenerate()),
    done: showLink,
  });
}

function openRevoke(ctx) {
  const unsure = known?.status !== 'ready';
  askSheet(ctx, {
    title: 'Revoke your calendar link?', danger: true,
    content: [
      unsure && h('p', null, 'The app couldn’t check whether there is a link. If there is one, this ends it.'),
      h('p', null, 'The link stops working on every device. You can create a new one later.'),
      h('p', null, 'Apple Calendar may keep showing the tasks it already has until you delete the subscription there.'),
    ],
    yes: 'Revoke link', busyText: 'Revoking…',
    work: async (late) => { const user = ctx.feed.userId(); await ctx.feed.revoke(); if (!late()) learn(ctx, user, null); },
    done: () => { toast('Calendar link revoked'); return false; },
  });
}

/** The one time the address is shown. */
function showLink(url, { body, setTitle, onWipe, close }) {
  const [id, onceId] = [uid('cal-link-url'), uid('cal-link-once')];
  const field = h('input', {
    id, class: 'input link-field', type: 'text', readonly: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '', onFocus: () => field.select(),
  });
  field.value = url; // not as an attribute, so wiping the value leaves no copy
  const said = h('p', { class: 'field-help', role: 'status' });
  const copy = h('button', { type: 'button', class: 'btn btn-primary', 'aria-describedby': onceId, onClick: async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      said.textContent = 'Copied. Paste it into your calendar app.';
    } catch {
      field.focus();
      field.select();
      said.textContent = 'This browser didn’t allow copying. The address is selected: copy it with your device’s Copy command.';
    }
  } }, 'Copy link');
  const open = h('a', { class: 'btn', href: webcalUrl(url) }, icon('calendar', { size: 18 }), 'Open in Calendar');
  onWipe(() => { field.value = ''; open.removeAttribute('href'); });
  setTitle('Your calendar link');
  body.replaceChildren(
    h('p', { id: onceId }, h('strong', null, 'This address is shown only this once.'), ' If you lose it, regenerate it.'),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: id }, 'Private address'), field),
    said,
    h('p', null, 'Press Copy link, then paste the address into your calendar app as a new subscription.'),
    h('p', { class: 'muted' }, 'iPhone or iPad: Settings, Calendar (under Apps on newer versions), Accounts, Add Account, Other, Add Subscribed Calendar. Mac: Calendar, File, New Calendar Subscription.'),
    h('p', { class: 'muted' }, 'Open in Calendar is a shortcut. The first request may go over plain http, where others on the network could read the address. Copying is safer.'),
    h('div', { class: 'confirm-actions' }, h('button', { type: 'button', class: 'btn', onClick: close }, 'Done'), open, copy));
  copy.focus({ preventScroll: true });
}
