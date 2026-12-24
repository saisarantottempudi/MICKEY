// A very small document for js/ui/lock.js (not a test file itself): tree moves, classes, attributes and
// events, nothing else. Install before importing modules that use the DOM.
export class FakeNode extends EventTarget {
  constructor(tag = '#text', text = '') {
    super();
    Object.assign(this, { tagName: tag.toUpperCase(), childNodes: [], parentNode: null, attrs: {}, dataset: {}, style: {}, text, disabled: false, scrollTop: 0, value: '' });
    const node = this;
    this.classList = {
      list: () => (node.attrs.class ?? '').split(/\s+/).filter(Boolean),
      contains(c) { return this.list().includes(c); },
      toggle(c, on = !this.contains(c)) { node.attrs.class = [...this.list().filter((x) => x !== c), ...(on ? [c] : [])].join(' '); },
      add(c) { this.toggle(c, true); }, remove(c) { this.toggle(c, false); },
    };
  }
  get children() { return this.childNodes.filter((n) => n.tagName !== '#TEXT'); }
  get textContent() { return this.text + this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) { this.childNodes = []; this.text = v; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  remove() { if (this.parentNode) { this.parentNode.childNodes = this.parentNode.childNodes.filter((n) => n !== this); this.parentNode = null; } }
  #take(nodes) { for (const n of nodes) { n.remove(); n.parentNode = this; } return nodes; }
  append(...nodes) { this.childNodes = [...this.childNodes, ...this.#take(nodes)]; }
  prepend(...nodes) { const got = this.#take(nodes); this.childNodes = [...got, ...this.childNodes]; }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  *walk() { for (const n of this.childNodes) { yield n; yield* n.walk(); } }
  matches(sel) { return sel.startsWith('.') ? this.classList.contains(sel.slice(1)) : sel.startsWith('#') ? this.attrs.id === sel.slice(1) : this.tagName === sel.toUpperCase(); }
  querySelectorAll(sel) { return [...this.walk()].filter((n) => sel.split(',').some((s) => n.matches(s.trim()))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { if (document.contains(this)) document.activeElement = this; }
}

export function installFakeDom() {
  const html = new FakeNode('html'); const body = new FakeNode('body');
  html.append(body);
  const document = Object.assign(new EventTarget(), {
    documentElement: html, body, activeElement: body, title: '', visibilityState: 'visible',
    createElement: (t) => new FakeNode(t), createElementNS: (_, t) => new FakeNode(t), createTextNode: (s) => new FakeNode('#text', s),
    contains: (n) => html.contains(n), querySelector: (s) => html.querySelector(s), getElementById: (id) => html.querySelector(`#${id}`),
  });
  const window = Object.assign(new EventTarget(), { scrollY: 0, scrollTo() {} });
  const store = new Map();
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const location = { reloads: 0, reload() { this.reloads++; } };
  for (const [k, v] of Object.entries({ document, window, localStorage, location, Node: FakeNode, BroadcastChannel: undefined, requestAnimationFrame: (fn) => setTimeout(fn, 0), matchMedia: () => ({ matches: true }) })) {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  return { document, window, body, localStorage, location };
}
/** An event with extra fields (key, persisted, ...). */
export const ev = (type, props = {}) => Object.assign(new Event(type, { cancelable: true }), props);
