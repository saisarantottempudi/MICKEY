// "Download .ics": one board's dated tasks as a calendar file, a copy made on this device.
import { h, icon, openSheet, toast } from './dom.js';
import { refocusOpener, uid } from './entry-sheet-parts.js';
import { openBoardOf } from './task-actions.js';
import { plural } from './todos-text.js';
import { buildIcs, feedTasks } from '../ics.js';
import { saveIcs, ICS_NAME } from '../ics-export.js';

/** What js/ics.js needs for one board, or null if the board has gone. */
function feedOf(store, boardId) {
  const board = openBoardOf(store, boardId);
  if (!board) return null;
  const space = store.state.spaces.find((s) => s.id === board.spaceId);
  return { tasks: store.listTasks(board.id), boardsById: { [board.id]: board }, spacesById: { [space.id]: space }, nowIso: new Date().toISOString() };
}

export function openCalendarFileSheet(store, boardId) {
  const feed = feedOf(store, boardId);
  if (!feed) { toast('That board is no longer here.'); return; }
  const opener = document.activeElement;
  const count = feedTasks(feed).length;
  const id = uid('cal-notes');
  const notes = h('input', { id, type: 'checkbox', 'aria-describedby': `${id}-help` });
  let close = () => {};
  async function save() {
    const now = feedOf(store, boardId); // it may have changed while the sheet was open
    if (!now) { close(); toast('That board is no longer here.'); return; }
    let how;
    try { how = await saveIcs(buildIcs({ ...now, includeNotes: notes.checked === true })); } catch (e) {
      console.warn('calendar file failed', e);
      toast('Couldn’t create the calendar file. Try again.');
      return;
    }
    if (how === 'cancelled') return;
    close();
    toast(`Calendar file ready: ${ICS_NAME}`);
  }
  const none = feed.boardsById[boardId].isDemo ? 'Demo tasks don’t go in calendar files. Try this on one of your own boards.'
    : 'There are no tasks with a date to put in a file. It holds open tasks with a date, and done ones for 7 days after you finish them.';
  close = openSheet(h('div', { class: 'cal-file' }, count ? [
    h('p', null, `The file holds ${plural(count, 'task')} from this board: every open task with a date, and done ones for 7 days after you finish them. Search and filters don’t change it.`),
    h('p', null, 'This file is a snapshot and won’t update itself.'),
    h('div', null,
      h('label', { class: 'cal-notes', for: id }, notes, h('span', null, 'Include notes')),
      h('p', { id: `${id}-help`, class: 'cal-warn' }, icon('alert', { size: 18 }), h('span', null, 'Anyone who has the file can read what is in it. Leave notes out if they are private.'))),
    h('div', { class: 'form-foot' }, h('div', { class: 'foot-actions' }, h('button', { type: 'button', class: 'btn btn-primary save-btn', onClick: save }, 'Download .ics'))),
  ] : h('p', null, none)), { title: 'Calendar file', onClose: refocusOpener(opener) });
}
