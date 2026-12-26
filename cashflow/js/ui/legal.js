// Privacy, cookie and terms pages (#/privacy, #/cookies, #/terms) and the links to them.
import { h } from './dom.js';
import { LEGAL_PAGES, UPDATED } from '../legal-text.js';
import { parseRoute } from '../routes.js';

export const legalLinks = () => h('nav', { class: 'legal-links', 'aria-label': 'Legal' },
  Object.entries(LEGAL_PAGES).map(([key, page]) => h('a', { id: `legal-${key}`, href: `#/${key}` }, page.title)));

export function render() {
  const page = LEGAL_PAGES[parseRoute(location.hash)] ?? LEGAL_PAGES.privacy;
  return h('article', { class: 'legal' },
    h('h1', null, page.title),
    h('p', { class: 'muted' }, `Last updated ${UPDATED}`),
    page.sections.map(([heading, ...parts]) => h('section', null, h('h2', null, heading),
      parts.map((p) => (Array.isArray(p) ? h('ul', null, p.map((li) => h('li', null, li))) : h('p', null, p))))),
    legalLinks());
}
