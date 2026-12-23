// The fixed habit glyph set (ids in models.js HABIT_ICONS) and the streak flame. 24x24 line icons,
// same stroke as js/ui/dom.js icons, decorative unless a label is given.
import { h } from './dom.js';
import { HABIT_ICONS } from '../models.js';

const PATHS = {
  check: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM8.5 12.5l2.5 2.5 4.5-5',
  walk: 'M13 5.5a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5zM9.5 21l2-6 2.5 2.5V21M11.5 15l1-6 3.5 3.5 2.5.5M12.5 9l-3 1.5-1.5 3',
  run: 'M15 5.5a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5zM5 20l4-1 2-3.5M11 15.5 14 13l-2.5-4 -3.5 1.5L6.5 13M11.5 9l3.5 1 1.5 3 3 .5M14 13l1 7',
  dumbbell: 'M3.5 9.5v5M6.5 7.5v9M17.5 7.5v9M20.5 9.5v5M6.5 12h11',
  book: 'M12 6.5C10 5 7 4.5 4 5v13c3-.5 6 0 8 1.5M12 6.5c2-1.5 5-2 8-1.5v13c-3-.5-6 0-8 1.5M12 6.5v13',
  water: 'M12 3.5s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11zM9.5 15a2.5 2.5 0 0 0 2.5 2.5',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  leaf: 'M5 19c0-8 5-13 14-14-1 9-6 14-14 14zM5 19l7-7',
  pen: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  code: 'M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5M13.5 5l-3 14',
  coin: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM14.5 9a2.5 2.5 0 0 0-2.5-1.5c-1.5 0-2.5.8-2.5 2s1 1.7 2.5 2 2.5.8 2.5 2-1 2-2.5 2A2.5 2.5 0 0 1 9.5 15M12 6v1.5M12 16.5V18',
  heart: 'M12 20s-7.5-4.5-7.5-10A4.25 4.25 0 0 1 12 7.5 4.25 4.25 0 0 1 19.5 10c0 5.5-7.5 10-7.5 10z',
};
const FLAME = 'M12 21c-3.6 0-6-2.4-6-5.6 0-3.4 2.6-5 3.4-8.4.2-.9 1.2-1.2 1.8-.5C13.8 9.4 18 11.6 18 15.4 18 18.6 15.6 21 12 21zM12 21c-1.4 0-2.4-1-2.4-2.4 0-1.6 1.4-2.4 2.4-4 1 1.6 2.4 2.4 2.4 4 0 1.4-1 2.4-2.4 2.4z';

/** Human names for the icon picker (radio labels). */
export const HABIT_ICON_NAMES = {
  check: 'Tick', walk: 'Walking', run: 'Running', dumbbell: 'Gym', book: 'Reading', water: 'Water',
  moon: 'Sleep', leaf: 'Growth', pen: 'Writing', code: 'Code', coin: 'Money', heart: 'Health',
};

const svg = (d, size, label) => h('svg', {
  viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
  'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'icon',
  'aria-hidden': label ? null : 'true', role: label ? 'img' : null, 'aria-label': label ?? null,
}, h('path', { d }));

export const habitIcon = (id, { size = 24, label } = {}) => svg(PATHS[HABIT_ICONS.includes(id) ? id : 'check'], size, label);
export const flameIcon = ({ size = 16 } = {}) => svg(FLAME, size);
