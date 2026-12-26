// To-dos screen: Today (#/todos) and one board (#/todos/<boardId>?view=board|table|calendar). DOM only:
// everything shown comes from todosViewModel (todos-vm.js); the navigation is todos-nav.js.
import { h, icon } from './dom.js';
import { todosViewModel, groupByDay, dueText, STARTER_SPACES } from './todos-vm.js';
import { completeTask, setArchived, openArchivedSheet, demoNote, demoTag } from './todos-actions.js';
import { openSpaceSheet } from './space-sheet.js';
import { openBoardSheet } from './board-sheet.js';
import { todosChrome } from './todos-nav.js';
import { spaceGlyph } from './space-icons.js';
import { boardView, holdRender } from './board-view.js';
import { tableView } from './table-view.js';
import { calendarView } from './calendar-view.js';
import { openTaskSheet } from './task-sheet.js';
import { PRIORITY_NAMES, plural } from './todos-text.js';
import { BOARD_VIEWS, parseTodosRoute, todosHref } from '../routes.js';

const VIEW_NAMES = { board: 'Board', table: 'Table', calendar: 'Calendar' };
const fmt = (iso, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T00:00:00Z`));

const vmOf = ({ store, today }) => todosViewModel(store.state, parseTodosRoute(location.hash), today);

/** Sidebar and top-bar picker, placed by the shell in app.js. */
export const chrome = (ctx) => todosChrome(ctx, vmOf(ctx));

/** No redraw while a card is being moved (see js/render-gate.js). */
export const hold = holdRender;

export function render(ctx) {
  const vm = vmOf(ctx);
  if (vm.missing) return missing(ctx, vm.missing);
  return vm.current ? boardScreen(ctx, vm.current) : todayScreen(ctx, vm);
}

// ---------------------------------------------------------------- today
function todayScreen(ctx, vm) {
  const { store, today } = ctx;
  const body = !vm.hasSpaces ? firstSpace(store, vm) : !vm.hasBoards ? firstBoard(store, vm) : agenda(ctx, vm);
  return h('div', { class: 'todos' },
    h('header', { class: 'todo-head' }, h('div', null, h('h1', null, 'Today'), h('p', { class: 'muted' }, fmt(today, { weekday: 'long', day: 'numeric', month: 'long' })))),
    vm.hasDemo && demoNote(store, 'The demo space holds made-up tasks. They aren’t synced.'),
    body);
}

function agenda(ctx, vm) {
  const { today } = ctx;
  const { overdue, today: now, next7 } = vm.today;
  // The tick to focus once a row is gone: the next one on the page, else the one before.
  const order = [...overdue, ...now, ...next7].map((i) => i.id);
  const nextOf = (id) => { const at = order.indexOf(id); return `tick-${order[at + 1] ?? order[at - 1]}`; };
  const rows = (items) => h('ul', { class: 'todo-rows' }, items.map((i) => row(ctx, i, nextOf(i.id))));
  const day = ({ date, items }, late = false) => h('li', { class: ['todo-day', date === today && 'is-today', late && 'is-late'] },
    gutter(date, today, late),
    items.length ? rows(items) : h('p', { class: 'todo-none muted' }, 'Nothing due today.'));
  const rest = vm.counts.later + vm.counts.undated;
  return h('div', { class: 'agenda' },
    overdue.length > 0 && part('Overdue', 'todo-overdue', groupByDay(overdue).map((g) => day(g, true))),
    part('Today', 'todo-today', [day({ date: today, items: now })], true),
    part('Next 7 days', 'todo-next', next7.length ? groupByDay(next7).map((g) => day(g)) : [h('li', { class: 'todo-none muted' }, 'Nothing due in the next 7 days.')]),
    rest > 0 && h('p', { class: 'ins-foot' }, `${plural(rest, 'more open task')} ${rest === 1 ? 'has' : 'have'} no date or ${rest === 1 ? 'is' : 'are'} due later. ${rest === 1 ? 'It stays on its board.' : 'They stay on their boards.'}`));
}

/** quiet: the heading is only for screen readers (the page title already says it). */
const part = (title, id, days, quiet = false) => h('section', { class: ['agenda-part', `is-${id}`], 'aria-labelledby': id },
  h('h2', { id, class: quiet ? 'visually-hidden' : null }, title), h('ul', { class: 'todo-days' }, days));

/** The diary margin: the day in figures, with its weekday (its month once it has passed). */
function gutter(date, today, late) {
  return h('div', { class: 'todo-date' },
    h('h3', { class: 'visually-hidden' }, `${dueText({ due: date }, today)}, ${fmt(date, { weekday: 'long' })}`),
    h('span', { class: 'todo-date-num', 'aria-hidden': 'true' }, fmt(date, { day: 'numeric' })),
    h('span', { class: 'todo-date-word', 'aria-hidden': 'true' }, fmt(date, late ? { month: 'short' } : { weekday: 'short' })));
}

function row(ctx, i, nextId) {
  const { store } = ctx;
  return h('li', { class: 'todo-row', dataset: { motion: `todo-${i.id}` } },
    h('button', { type: 'button', class: 'tick-btn is-small', id: `tick-${i.id}`, 'aria-label': `Mark done: ${i.title}`, onClick: () => completeTask(store, i, nextId) },
      h('svg', { viewBox: '0 0 24 24', width: 22, height: 22, 'aria-hidden': 'true', class: 'tick-mark' },
        h('circle', { class: 'tick-ring', cx: 12, cy: 12, r: 10 }), h('path', { class: 'tick-check', d: 'M7.5 12.5l3 3 6-6.5' }))),
    h('button', { type: 'button', id: `open-${i.id}`, class: 'todo-open task-open', 'aria-haspopup': 'dialog', onClick: () => openTaskSheet(ctx, { taskId: i.id }) },
      h('span', { class: 'todo-title' }, i.title),
      h('span', { class: 'todo-meta' },
        i.dueTime && h('span', { class: 'todo-time' }, i.dueTime),
        i.priority !== 'none' && h('span', { class: ['todo-prio', `is-${i.priority}`] }, PRIORITY_NAMES[i.priority]),
        h('span', { class: 'todo-where' }, spaceGlyph({ icon: i.spaceIcon, color: i.spaceColor }, { small: true }), h('span', null, `${i.spaceName} / ${i.boardName}`)),
        i.isDemo && demoTag())));
}

// ---------------------------------------------------------------- nothing here yet
function firstSpace(store, vm) {
  const archived = vm.archived.spaces.length;
  return h('section', { class: 'acc-empty todo-empty', 'aria-labelledby': 'todos-empty' },
    h('h2', { id: 'todos-empty', class: 'empty-title' }, archived ? 'All your spaces are archived' : 'Start with a space'),
    h('p', { class: 'empty-lede' }, 'A space is one area of your life. Inside it you keep boards, and on each board the tasks. Pick a name to begin with, and change it if you like:'),
    h('ul', { class: 'starter-list' }, STARTER_SPACES.map((s) => h('li', null,
      h('button', { type: 'button', class: 'starter', 'aria-haspopup': 'dialog', onClick: () => openSpaceSheet(store, null, { name: s.name, icon: s.icon, color: s.color }) },
        spaceGlyph(s),
        h('span', { class: 'starter-text' }, h('span', { class: 'starter-name' }, s.name), h('span', { class: 'muted' }, s.hint)),
        icon('plus', { size: 20 }))))),
    h('div', { class: 'todo-actions' },
      h('button', { type: 'button', class: 'btn', 'aria-haspopup': 'dialog', onClick: () => openSpaceSheet(store) }, 'Use another name'),
      archived > 0 && h('button', { type: 'button', class: 'btn', 'aria-haspopup': 'dialog', onClick: () => openArchivedSheet(store, vm.archived) }, 'See archived spaces')));
}

function firstBoard(store, vm) {
  return h('section', { class: 'acc-empty todo-empty', 'aria-labelledby': 'boards-empty' },
    h('h2', { id: 'boards-empty', class: 'empty-title' }, 'Now add a board'),
    h('p', { class: 'empty-lede' }, 'A board holds the tasks for one piece of work, in columns from To do to Done. Dated tasks from every board show up here.'),
    h('ul', { class: 'starter-list' }, vm.spaces.map((s) => h('li', null,
      h('button', { type: 'button', class: 'starter', 'aria-haspopup': 'dialog', onClick: () => openBoardSheet(store, null, s.id) },
        spaceGlyph(s), h('span', { class: 'starter-text' }, h('span', { class: 'starter-name' }, `Add a board to ${s.name}`)), icon('plus', { size: 20 }))))));
}

function missing({ store }, m) {
  const archived = m.reason === 'archived';
  const noun = m.store === 'spaces' ? 'space' : 'board';
  return h('section', { class: 'placeholder' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon(archived ? 'archive' : 'info', { size: 28 })),
    h('h1', { class: 'todo-wrap' }, archived ? `${m.name} is archived` : 'This board isn’t here'),
    h('p', { class: 'muted' }, archived
      ? `Everything in this ${noun} is kept. Unarchive it to see it again.`
      : 'It may have been deleted, or the link is old. Your other boards are unchanged.'),
    h('div', { class: 'todo-actions' },
      archived && h('button', { type: 'button', class: 'btn btn-primary', onClick: () => setArchived(store, m.store, { id: m.id, name: m.name }, false) }, `Unarchive ${noun}`),
      h('a', { class: ['btn', !archived && 'btn-primary'], href: todosHref() }, 'Go to Today')));
}

// ---------------------------------------------------------------- one board
function boardScreen(ctx, b) {
  const { store } = ctx;
  return h('div', { class: 'todos is-board' },
    h('header', { class: 'todo-head' },
      h('div', null,
        h('p', { class: 'todo-crumb' }, spaceGlyph(b.space, { small: true }), h('span', null, b.space.name), b.isDemo && demoTag()),
        h('h1', { class: 'todo-wrap' }, b.name)),
      h('div', { class: 'todo-actions' },
        h('button', {
          type: 'button', id: `edit-board-${b.id}`, class: 'btn', 'aria-haspopup': 'dialog',
          onClick: () => { const rec = store.state.boards.find((x) => x.id === b.id); if (rec) openBoardSheet(store, rec); },
        }, icon('edit', { size: 18 }), 'Edit board'),
        h('button', { type: 'button', id: 'new-task', class: 'btn btn-primary', 'aria-haspopup': 'dialog', onClick: () => openTaskSheet(ctx, { boardId: b.id }) }, icon('plus', { size: 18 }), 'New task'))),
    h('nav', { class: 'view-tabs', 'aria-label': 'Board views' }, BOARD_VIEWS.map((v) => h('a', {
      href: todosHref(b.id, v), 'aria-current': v === b.view ? 'page' : null,
    }, VIEW_NAMES[v]))),
    b.isDemo && demoNote(store, 'This is a demo board with made-up tasks. It isn’t synced.'),
    PANELS[b.view](ctx, b));
}

// A panel is (ctx, current) -> HTMLElement, current as in todosViewModel.
const PANELS = { board: boardView, table: tableView, calendar: calendarView };
