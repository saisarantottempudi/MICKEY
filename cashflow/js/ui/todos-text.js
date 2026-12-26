// Small text helpers shared by the to-dos screens. Pure.

/** Titles and names can be long: toasts and announcements show the start. */
export function short(s, max = 48) {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '').trimEnd()}…`; // never half an emoji
}
export const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

export const PRIORITY_NAMES = { none: 'No priority', low: 'Low priority', medium: 'Medium priority', high: 'High priority' };
export const PRIORITY_SHORT = { none: 'None', low: 'Low', medium: 'Medium', high: 'High' };
