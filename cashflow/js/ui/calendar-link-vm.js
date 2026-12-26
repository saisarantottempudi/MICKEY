// What Settings > Calendar shows in each state. Pure: no DOM, no I/O.
import { feedMessage } from '../calendar-feed.js';

const FALLBACK = 'Without a link you can still save a copy: open a board in To-dos, choose Calendar, then Download .ics.';

/** Said under the section whenever a link can be made. */
export const LIMITS = Object.freeze([
  'It is one-way. Your calendar shows your dated tasks; changing them there changes nothing here.',
  'Apple Calendar refreshes on its own schedule, about every 15 minutes or longer, so changes don’t show at once.',
  'Anyone who has the link can read your dated tasks: titles, dates, priorities, and board and space names. The app’s PIN lock doesn’t protect it.',
  'It works only after you have set up the calendar-feed function in your Supabase project (the steps are in the repository, supabase/functions/calendar-feed/README.md).',
  'Your Supabase project’s own request logs may record the full link address. People with access to that project may be able to see them.',
  'It keeps working if you sign out or erase this device. Revoke it here first if you want it to stop.',
]);

function madeOn(iso) {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : `Created ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).format(at)}. `;
}

/**
 * info: sync.info(), or null without sync. known: what was last heard about the link: null (not asked yet),
 * {status: 'loading'}, {status: 'ready', row: {includeNotes, createdAt} | null, checking?} or {status: 'error', error}.
 * saving: a change of the notes choice is on its way.
 * -> {state, title, value, tone?, actions: ('create' | 'notes' | 'regenerate' | 'revoke' | 'retry')[], fallback, notes?}
 * notes: true or false only when that is what the server has as far as we know, null when it can't be said:
 * the page must never look private while the link serves notes.
 */
export function calendarLinkVm({ syncConfig, info, known, online = true, saving = false }) {
  const vm = (state, title, value, more = {}) => ({ state, title, value, actions: [], fallback: false, ...more });
  if (!syncConfig?.ok) return vm('off', 'A calendar link needs sync', `The link is served by your own Supabase project, so set up Sync above first. ${FALLBACK}`, { fallback: true });
  if (!info) return vm('starting', 'Calendar link', 'Waiting for sync to start…');
  if (info.pendingMerge) return vm('merge', 'Finish signing in first', `Answer the merge question under Sync, then come back here. ${FALLBACK}`, { fallback: true });
  if (!info.signedIn) return vm('signed-out', 'Sign in to sync first', `The link shows the tasks in your own Supabase project. Sign in under Sync to make one. ${FALLBACK}`, { fallback: true });
  if (known?.status === 'ready') {
    if (!known.row) return vm('none', 'No calendar link', 'Make a private link that shows your dated tasks in Apple Calendar.', { actions: ['create'] });
    return vm('exists', 'A link exists', `${madeOn(known.row.createdAt)}The address was shown once and isn’t saved anywhere, so it can’t be shown again. If you’ve lost it, regenerate it.`, { actions: ['notes', 'regenerate', 'revoke'], notes: online && !saving && !known.checking ? known.row.includeNotes : null });
  }
  if (!online) return vm('offline', 'You’re offline', 'Connect to the internet to see or change your calendar link.', { actions: ['retry'] });
  // Ending a link needs no knowledge of it. Without the table there is none.
  if (known?.status === 'error') return vm('error', 'Couldn’t check your calendar link', feedMessage(known.error), { tone: 'warning', actions: known.error?.code === 'schema' ? ['retry'] : ['retry', 'revoke'] });
  return vm('checking', 'Calendar link', 'Checking…');
}
