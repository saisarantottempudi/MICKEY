// The fixed glyph and colour sets for to-do spaces (ids in js/todos.js). Colours are tokens: an element
// with data-tone="<id>" gets --tone (css/todos.css).
import { h, lineIcon } from './dom.js';
import { SPACE_ICONS, TODO_COLORS } from '../todos.js';

const PATHS = {
  folder: 'M3.5 6.5h6l2 2.5h9v10h-17z',
  briefcase: 'M3.5 8h17v11h-17zM9 8V5.5h6V8M3.5 13h17M12 12v2',
  home: 'M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z',
  plane: 'M20.5 3.5 3.5 10.5l6.5 3.5 3.5 6.5zM20.5 3.5 10 14',
  heart: 'M12 20s-7.5-4.5-7.5-10A4.25 4.25 0 0 1 12 7.5 4.25 4.25 0 0 1 19.5 10c0 5.5-7.5 10-7.5 10z',
  book: 'M12 6.5C10 5 7 4.5 4 5v13c3-.5 6 0 8 1.5M12 6.5c2-1.5 5-2 8-1.5v13c-3-.5-6 0-8 1.5M12 6.5v13',
  star: 'M12 3.75l2.55 5.2 5.7.8-4.13 4.02.98 5.68L12 16.75l-5.1 2.7.98-5.68L3.75 9.75l5.7-.8z',
  cart: 'M3 4.5h2.5L8 15h9.5l2.5-7.5H6.3M9 19.5h.01M16.5 19.5h.01',
  code: 'M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5M13.5 5l-3 14',
  leaf: 'M5 19c0-8 5-13 14-14-1 9-6 14-14 14zM5 19l7-7',
  people: 'M9 11a3.25 3.25 0 1 0 0-6.5A3.25 3.25 0 0 0 9 11zM3 19.5c.4-3.2 2.8-5.5 6-5.5s5.6 2.3 6 5.5M16 11a2.75 2.75 0 1 0 0-5.5M17.5 14.2c2 .6 3.3 2.6 3.5 5.3',
  tools: 'M14.5 6.5a4 4 0 0 1 5-2.5l-2.5 2.5.5 2 2 .5L22 6.5a4 4 0 0 1-5.5 4.5L8 19.5A2.1 2.1 0 0 1 5 16.5L13.5 8a4 4 0 0 1 1-1.5z',
};

export const SPACE_ICON_NAMES = {
  folder: 'Folder', briefcase: 'Work', home: 'Home', plane: 'Travel', heart: 'Heart', book: 'Study',
  star: 'Star', cart: 'Shopping', code: 'Code', leaf: 'Growth', people: 'People', tools: 'Repairs',
};
export const COLOR_NAMES = {
  green: 'Green', blue: 'Blue', purple: 'Purple', pink: 'Pink', red: 'Red', orange: 'Orange', yellow: 'Yellow', grey: 'Grey',
};

export const spaceIcon = (id, opts) => lineIcon(PATHS[SPACE_ICONS.includes(id) ? id : SPACE_ICONS[0]], opts);
export const toneOf = (color) => (TODO_COLORS.includes(color) ? color : TODO_COLORS[0]);

/** The space's icon on a tint of its colour. Decorative: its name is always next to it. */
export const spaceGlyph = ({ icon, color }, { small = false } = {}) => h('span', { class: ['space-glyph', small && 'is-small'], dataset: { tone: toneOf(color) }, 'aria-hidden': 'true' },
  spaceIcon(icon, { size: small ? 16 : 20 }));
