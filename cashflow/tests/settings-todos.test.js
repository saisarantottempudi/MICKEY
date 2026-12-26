// Settings > Data must not forget to-dos and habits: what the import and erase sheets say will go, and
// the to-dos nobody can see (their board or space isn't on this device), which a backup leaves out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.js';
import * as logic from '../js/settings-logic.js';
import { DEFAULT_COLUMNS } from '../js/todos.js';

const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => { const t = realTimeout(fn, ms, ...a); if (ms > 1000) t.unref(); return t; }; // toasts
installFakeDom();
const { dataSection, openEraseSheet } = await import('../js/ui/settings-data.js');
const { syncSection } = await import('../js/ui/settings-sync.js');

const EMPTY = { accounts: [], entries: [], rules: [], goals: [], habits: [], spaces: [], boards: [], tasks: [], settings: {} };
const S = { id: 's', name: 'S' };
const B = { id: 'b', spaceId: 's', name: 'B', columns: DEFAULT_COLUMNS(), labels: [] };
const task = (id, boardId = 'b', over = {}) => ({ id, boardId, columnId: 'todo', title: id, ...over });
const FILE = JSON.stringify({ version: 1, accounts: [], entries: [], rules: [], goals: [], settings: [] });

const sheet = () => document.querySelector('.sheet')?.textContent ?? '';
const section = (state, sync = null) => dataSection({ store: { state: { ...EMPTY, ...state } }, today: '2026-05-20', sync });
const text = (els) => els.map((e) => e?.textContent ?? '').join('\n');
async function importSheet(state) {
  installFakeDom();
  const file = section(state).find((e) => e?.getAttribute?.('type') === 'file');
  file.files = [{ name: 'copy.json', size: 1000, text: async () => FILE }];
  file.dispatchEvent(new Event('change'));
  await new Promise((r) => setImmediate(r));
  assert.match(sheet(), /Import this backup\?/);
  return sheet();
}
function eraseSheet(state) {
  installFakeDom();
  openEraseSheet({ state: { ...EMPTY, ...state } });
  return sheet();
}

test('import sheet: a device with only habits or to-dos is told what will be replaced', async () => {
  const s = await importSheet({ habits: [{ id: 'h' }], spaces: [S], boards: [B], tasks: [task('t1'), task('t2')] });
  assert.match(s, /Everything on this device will be replaced: 1 habit, 1 space, 1 board and 2 tasks\./);
  assert.match(s, /Export a backup first/);
  assert.doesNotMatch(s, /no data yet|hidden/);
  assert.match(await importSheet({}), /no data yet/);
});

test('import sheet: hidden to-dos are left out of the counts a backup would hold, and named on their own line', async () => {
  const state = { spaces: [S], boards: [B, { ...B, id: 'lost', spaceId: 'gone' }], tasks: [task('t1'), task('x', 'nowhere'), task('y', 'lost')] };
  const s = await importSheet(state);
  assert.match(s, /will be replaced: 1 space, 1 board and 1 task\./);
  assert.match(s, /3 hidden to-do items will also be removed\. They aren’t included in backups\./);
  assert.match(await importSheet({ spaces: [S], boards: [B], tasks: [task('x', 'nowhere')] }), /1 hidden to-do item will also be removed\. It isn’t included in backups\./);
});

test('import sheet: a device holding only hidden to-dos never reads "no data yet"', async () => {
  for (const over of [{}, { isDemo: true }]) {
    const s = await importSheet({ tasks: [task('x', 'nowhere', over)] });
    assert.doesNotMatch(s, /no data yet|no records on|replaced: no/);
    assert.match(s, /Everything on this device will be replaced\./);
    assert.match(s, /Replace my data/);
    assert.equal(/hidden/.test(s), !over.isDemo); // demo ones are only examples
  }
});

test('erase sheet: counts to-dos and habits, and says hidden ones go too', () => {
  const s = eraseSheet({ habits: [{ id: 'h' }], spaces: [S], boards: [B], tasks: [task('t1'), task('x', 'nowhere')] });
  assert.match(s, /permanently deletes 1 habit, 1 space, 1 board and 1 task and your settings/);
  assert.match(s, /1 hidden to-do item will also be removed\. It isn’t included in backups\./);
  assert.doesNotMatch(eraseSheet({ tasks: [task('t1')], spaces: [S], boards: [B] }), /hidden/);
});

test('Settings > Data shows hidden to-dos without sync, from the device’s own records', () => {
  const state = { spaces: [S], boards: [B], tasks: [task('x', 'nowhere'), task('y', 'nowhere')] };
  const shown = text(section(state));
  assert.match(shown, /2 to-do items are hidden/);
  assert.match(shown, /They aren’t included in backups/);
  assert.doesNotMatch(text(section({ spaces: [S], boards: [B], tasks: [task('t')] })), /hidden/);
  assert.match(text(section({ tasks: [task('x', 'nowhere')] })), /Deletes every account/); // erase row: not "Nothing stored yet"
  // Said once: the Sync section no longer repeats it.
  const sync = { info: () => ({ signedIn: true, status: 'synced', email: 'a@example.com', orphans: 2 }) };
  assert.doesNotMatch(text(syncSection({ sync })), /hidden/);
});

test('hasRealData counts habits; countsText names every kind present and skips the rest', () => {
  assert.equal(logic.hasRealData({ ...EMPTY, habits: [{ id: 'h' }] }), true);
  assert.equal(logic.countsText({ spaces: 1, boards: 2, tasks: 1 }), '1 space, 2 boards and 1 task');
  assert.equal(logic.countsText({ accounts: 1, entries: 2 }), '1 account and 2 entries');
  assert.equal(logic.countsText({}), 'no records');
});

test('orphanMessage: plain, counted, silent at zero', () => {
  assert.equal(logic.orphanMessage(0), null);
  assert.match(logic.orphanMessage(1), /^1 to-do item is hidden because its board or space.*It isn’t included in backups\./);
  assert.match(logic.orphanMessage(3), /^3 to-do items are hidden because their board or space.*They aren’t included in backups\./);
});
