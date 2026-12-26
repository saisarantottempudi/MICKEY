// Launcher (#/): a floating icon per module. DOM only: the words come from launcherStatus.
import { h, icon } from './dom.js';
import { launcherStatus } from './launcher-vm.js';
import { legalLinks } from './legal.js';
import { createPhrasePicker } from '../greeting.js';

const phraseFor = createPhrasePicker();

const TILES = [
  { key: 'cashflow', href: '#/home', icon: 'wallet' },
  { key: 'habits', href: '#/habits', icon: 'habits' },
  { key: 'todos', href: '#/todos', icon: 'todos' },
];
// Not built yet: shown so the page has its final shape, not linked anywhere.
const SOON = [
  { key: 'pomodoro', name: 'Pomodoro', icon: 'timer' },
  { key: 'cv', name: 'CV and résumé', icon: 'document' },
];

const longDate = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
  .format(new Date(`${iso}T00:00:00Z`));

export function render({ store, today }) {
  const status = launcherStatus(store.state, today);
  return h('div', { class: 'launcher' },
    h('header', { class: 'launcher-head' }, h('h1', null, `${phraseFor(new Date().getHours())}, welcome to MICKEY!`), h('p', { class: 'muted' }, longDate(today))),
    h('ul', { class: 'books' }, [...TILES.map((t) => h('li', null,
      // The id keeps keyboard focus on the tile when its status text changes under it.
      h('a', { class: 'book', id: `book-${t.key}`, href: t.href },
        h('span', { class: 'book-label' },
          h('span', { class: 'book-name' }, status[t.key].line),
          ' ',
          h('span', { class: 'book-status' }, status[t.key].detail)),
        h('span', { class: 'book-icon', 'aria-hidden': 'true' }, icon(t.icon, { size: 32 }))))),
    ...SOON.map((t) => h('li', null, h('div', { class: 'book is-soon' },
      h('span', { class: 'book-label' }, h('span', { class: 'book-name' }, t.name), ' ', h('span', { class: 'book-status' }, 'Coming soon')),
      h('span', { class: 'book-icon', 'aria-hidden': 'true' }, icon(t.icon, { size: 32 })))))]),
    legalLinks());
}
