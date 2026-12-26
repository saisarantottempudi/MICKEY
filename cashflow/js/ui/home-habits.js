// Home card "Today's habits": tick buttons for manual habits, live status for money habits. With no
// habits at all it shrinks to one quiet prompt row, so Home stays uncluttered.
import { h, icon } from './dom.js';
import { homeHabitsVm } from './habits-vm.js';
import { habitIcon } from './habit-icons.js';
import { tickButton } from './habits.js';
import { openHabitSheet } from './habit-sheet.js';

export function homeHabits(store, today) {
  const vm = homeHabitsVm(store.state, today);
  if (!vm.hasHabits) {
    return h('section', { class: 'habit-prompt', 'aria-label': 'Habits' },
      icon('habits', { size: 20 }),
      h('p', null, 'Build a habit, like a no-spend day or a daily walk.'),
      h('button', { type: 'button', class: 'btn-link', 'aria-haspopup': 'dialog', onClick: () => openHabitSheet(store) }, 'Add habit'));
  }
  const done = vm.items.filter((i) => i.status.tone === 'done').length;
  return h('section', { class: 'panel home-habits', 'aria-labelledby': 'hh-title' },
    h('div', { class: 'section-head' },
      h('h2', { id: 'hh-title' }, 'Today’s habits'),
      vm.items.length > 0 && h('p', { class: 'section-meta' }, `${done} of ${vm.items.length} done`)),
    vm.items.length === 0
      ? h('p', { class: 'muted panel-empty' }, 'Nothing scheduled today.')
      : h('ul', { class: 'hh-list' }, vm.items.map((i) => h('li', { class: 'hh-item', dataset: { motion: `hh-${i.id}` } },
        h('span', { class: 'habit-glyph is-small', 'aria-hidden': 'true' }, habitIcon(i.icon, { size: 18 })),
        h('span', { class: 'hh-text' }, h('span', { class: 'hh-name' }, i.name), h('span', { class: 'muted hh-streak' }, i.streakText)),
        i.kind === 'manual'
          ? tickButton({ id: i.id, name: i.name, ticked: i.ticked }, store, today, { small: true })
          : h('span', { class: ['habit-status', `is-${i.status.tone}`] }, i.status.label)))),
    h('a', { class: 'panel-link', href: '#/habits' }, 'All habits', icon('chevron', { size: 18 })));
}
