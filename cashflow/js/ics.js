// To-dos as an iCalendar file (RFC 5545). Pure, and it must stay without imports: the calendar function
// (supabase/functions/calendar-feed/) runs a byte-identical copy. After a change here run
// `node scripts/sync-ics.mjs` (tests/ics.test.js compares the two).
//
// Everything in a record is untrusted: it may come straight from the database. Text can't end a property
// or start another one, and a record whose id or date is unusable is left out.

const LIMITS = { events: 5000, title: 200, name: 60, notes: 2000 }; // text limits as in js/todos.js
const LINE_OCTETS = 75; // without the line break
const TIMED_MINUTES = 30;
const DAY_MS = 86400000;
const PRIORITY = { none: 'No priority', low: 'Low priority', medium: 'Medium priority', high: 'High priority' };

// ---------------------------------------------------------------- text
/** Plain text: every kind of line break is \n, no control characters, no half characters, at most max long. */
function clean(value, max) {
  const s = (typeof value === 'string' ? value : '')
    .replace(/\r\n|[\r\v\f\u0085\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\0-\x09\x0b-\x1f\x7f-\x9f]/g, '')
    .replace(/\p{Surrogate}/gu, '\ufffd');
  return s.length <= max ? s : `${s.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…`;
}

/** A TEXT value (RFC 5545 3.3.11). s must be clean. */
const escapeText = (s) => s.replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');

/** A content line folded to 75 octets, only between whole characters; the next lines start with a space. */
function fold(line) {
  let out = '';
  let used = 0;
  for (const ch of line) {
    const cp = ch.codePointAt(0);
    const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (used + size > LINE_OCTETS) { out += '\r\n '; used = 1; }
    out += ch;
    used += size;
  }
  return `${out}\r\n`;
}

// ---------------------------------------------------------------- dates (always UTC maths, never the clock)
/** Milliseconds of a real date written YYYY-MM-DD, else null. */
function dayMs(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(iso)) return null;
  const at = new Date(`${iso}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(iso) ? at.getTime() : null;
}
const isTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const stampOf = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, ''); // YYYYMMDDTHHMMSSZ

/** DTSTART and DTEND: all day, or floating local time (no zone, so 18:00 is 18:00 wherever it is read). */
function when(task) {
  const day = dayMs(task.due);
  const timed = isTime(task.dueTime);
  const start = timed ? day + (Number(task.dueTime.slice(0, 2)) * 60 + Number(task.dueTime.slice(3))) * 60000 : day;
  const end = start + (timed ? TIMED_MINUTES * 60000 : DAY_MS);
  const line = (name, ms) => (timed ? `${name}:${stampOf(ms).slice(0, 15)}` : `${name};VALUE=DATE:${stampOf(ms).slice(0, 8)}`);
  // After 9999-12-31 there is no four-digit year to end in. DTEND is optional.
  return [line('DTSTART', start), ...(end > Date.UTC(9999, 11, 31, 23, 59, 59) ? [] : [line('DTEND', end)])];
}

// ---------------------------------------------------------------- which tasks
/**
 * When the task was completed (timestamp), or null if it is not done. The same rule as effectiveDoneAt in
 * js/todos.js, kept equal by a test: the column decides (the first one if the board no longer has the
 * task's), doneAt only says when, else the last change does.
 */
export function effectiveDoneAt(board, task) {
  const column = board.columns.find((c) => c.id === task.columnId) ?? board.columns[0];
  return column.done ? task.doneAt ?? task.updatedAt : null;
}

const isRecord = (v) => v !== null && typeof v === 'object';
const lookup = (byId, id) => (byId instanceof Map ? byId.get(id) : isRecord(byId) && Object.hasOwn(byId, id) ? byId[id] : undefined);
// deleted_at: the database's own delete mark, in case a row is passed as it is.
const inUse = (rec) => isRecord(rec) && !rec.deletedAt && !rec.deleted_at && !rec.archived && !rec.isDemo;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byWhen = (a, b) => cmp(a.due, b.due) || cmp(isTime(a.dueTime) ? a.dueTime : '', isTime(b.dueTime) ? b.dueTime : '') || cmp(a.id, b.id);

function placeOf(task, boardsById, spacesById) {
  const board = lookup(boardsById, task.boardId);
  if (!inUse(board) || !Array.isArray(board.columns) || !board.columns.length || !board.columns.every(isRecord)) return null;
  const space = lookup(spacesById, board.spaceId);
  return inUse(space) ? { board, space } : null;
}

function nowMs(nowIso) {
  const ms = typeof nowIso === 'string' ? Date.parse(nowIso) : NaN;
  if (Number.isNaN(ms)) throw new RangeError('nowIso must be a timestamp');
  return ms;
}

/**
 * The tasks buildIcs writes, sorted by date, time and id; same arguments. Left out: no real date, deleted,
 * demo, a board or space that is missing, deleted, archived or demo, and done more than doneDays ago.
 * Beyond maxEvents the oldest dates are dropped.
 */
export function feedTasks({ tasks, boardsById, spacesById, nowIso, doneDays = 7, maxEvents = LIMITS.events }) {
  const now = nowMs(nowIso);
  const seen = new Set();
  return tasks.filter((t) => {
    if (!inUse(t) || typeof t.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(t.id) || seen.has(t.id) || dayMs(t.due) === null) return false;
    const place = placeOf(t, boardsById, spacesById);
    if (!place) return false;
    const doneAt = effectiveDoneAt(place.board, t);
    if (doneAt !== null && !(now - Date.parse(doneAt) <= doneDays * DAY_MS)) return false; // also when unreadable
    seen.add(t.id);
    return true;
  }).sort(byWhen).slice(-maxEvents);
}

// ---------------------------------------------------------------- the file
/**
 * The calendar as text (CRLF lines). tasks, boards and spaces are app records, raw or settled: whether a
 * task is done is worked out here from its board's columns. boardsById / spacesById: a Map or a plain
 * object. nowIso stamps the events and dates the done rule. Notes are written only if includeNotes === true.
 * maxBytes caps the size of the file: the events with the oldest dates are left out, never half of one.
 */
export function buildIcs({ tasks, boardsById, spacesById, nowIso, includeNotes = false, doneDays = 7, maxEvents = LIMITS.events, maxBytes = Infinity }) {
  const stamp = stampOf(nowMs(nowIso));
  const event = (t) => {
    const { board, space } = placeOf(t, boardsById, spacesById);
    const title = clean(t.title, LIMITS.title) || 'Untitled task';
    const priority = Object.hasOwn(PRIORITY, t.priority) ? PRIORITY[t.priority] : PRIORITY.none;
    const notes = includeNotes === true ? clean(t.notes, LIMITS.notes) : '';
    const about = `${clean(space.name, LIMITS.name)} / ${clean(board.name, LIMITS.name)} · ${priority}${notes && `\n${notes}`}`;
    return [
      'BEGIN:VEVENT',
      `UID:${t.id}@todos.local`,
      `DTSTAMP:${stamp}`,
      ...when(t),
      `SUMMARY:${escapeText(effectiveDoneAt(board, t) === null ? title : `✓ ${title}`)}`,
      `DESCRIPTION:${escapeText(about)}`,
      'STATUS:CONFIRMED',
      'END:VEVENT',
    ];
  };
  const text = (lines) => lines.map(fold).join('');
  const head = text([
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//To-dos//Calendar feed 1.0//EN',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:MICKEY To-dos',
    'REFRESH-INTERVAL;VALUE=DURATION:PT15M',
    'X-PUBLISHED-TTL:PT15M',
  ]);
  const foot = text(['END:VCALENDAR']);
  const octets = (part) => new TextEncoder().encode(part).length;
  let room = maxBytes - octets(head) - octets(foot);
  const events = []; // newest first, while there is room
  for (const t of feedTasks({ tasks, boardsById, spacesById, nowIso, doneDays, maxEvents }).reverse()) {
    const one = text(event(t));
    room -= octets(one);
    if (room < 0) break;
    events.push(one);
  }
  return head + events.reverse().join('') + foot;
}
