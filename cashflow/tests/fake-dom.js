// A very small document for js/ui modules (not a test file itself): tree moves, classes, attributes and
// events, nothing else. Install before importing modules that use the DOM.
export class FakeNode extends EventTarget {
  constructor(tag = '#text', text = '') {
    super();
    Object.assign(this, { tagName: tag.toUpperCase(), childNodes: [], parentNode: null, attrs: {}, dataset: {}, style: {}, text, disabled: false, scrollTop: 0, scrollWidth: 0, clientWidth: 0 });
    const node = this;
    this.classList = {
      list: () => (node.attrs.class ?? '').split(/\s+/).filter(Boolean),
      contains(c) { return this.list().includes(c); },
      toggle(c, on = !this.contains(c)) { node.attrs.class = [...this.list().filter((x) => x !== c), ...(on ? [c] : [])].join(' '); },
      add(c) { this.toggle(c, true); }, remove(c) { this.toggle(c, false); },
    };
  }
  get id() { return this.attrs.id ?? ''; }
  // As in a browser: the attribute until something is typed; a select has its selected (else first) option's.
  get value() {
    if (this.typed !== undefined) return this.typed;
    if (this.tagName !== 'SELECT') return this.attrs.value ?? '';
    const options = this.querySelectorAll('option');
    return (options.find((o) => o.attrs.selected !== undefined) ?? options[0])?.attrs.value ?? '';
  }
  set value(v) { this.typed = String(v); }
  replaceChildren(...nodes) { for (const n of [...this.childNodes]) n.remove(); this.append(...nodes); }
  blur() { if (document.activeElement === this) document.activeElement = document.body; }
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
  replaceWith(node) { const p = this.parentNode; p.insertBefore(node, this); this.remove(); }
  insertBefore(node, ref) {
    if (!ref) { this.append(node); return node; }
    this.#take([node]);
    const at = this.childNodes.indexOf(ref);
    this.childNodes = [...this.childNodes.slice(0, at), node, ...this.childNodes.slice(at)];
    return node;
  }
  get isConnected() { return document.contains(this); }
  closest(sel) { for (let x = this; x?.tagName; x = x.parentNode) if (sel.split(',').some((s) => x.matches(s.trim()))) return x; return null; }
  cloneNode() {
    const copy = new FakeNode(this.tagName, this.text);
    copy.attrs = { ...this.attrs };
    copy.append(...this.childNodes.map((n) => n.cloneNode()));
    return copy;
  }
  /** No layout: a test that drags with a pointer replaces this. */
  getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }; }
  #captures = [];
  addEventListener(type, fn, opts) { if (opts === true || opts?.capture) this.#captures.push([type, fn]); else super.addEventListener(type, fn, opts); }
  /** Events made with bubbles: true go down through capture listeners, then up, with the original target. */
  dispatchEvent(e) {
    if (!e.bubbles) return super.dispatchEvent(e);
    Object.defineProperty(e, 'target', { value: this, configurable: true });
    const path = [];
    for (let x = this; x; x = x.parentNode) path.unshift(x);
    for (const x of path) for (const [type, fn] of x.#captures) if (type === e.type && !e.cancelBubble) fn.call(x, e);
    for (let x = this; x && !e.cancelBubble; x = x.parentNode) EventTarget.prototype.dispatchEvent.call(x, e);
    return !e.defaultPrevented;
  }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  *walk() { for (const n of this.childNodes) { yield n; yield* n.walk(); } }
  /** Descendant chains of tag, .class, #id, [attr], [attr="value"] and :not(one of those). */
  matches(sel) {
    const parts = sel.trim().split(/\s+/);
    if (!this.#matchesOne(parts.pop())) return false;
    let up = this.parentNode;
    while (parts.length && up) { if (up.#matchesOne(parts.at(-1))) parts.pop(); up = up.parentNode; }
    return !parts.length;
  }
  #matchesOne(sel) {
    if (this.tagName === '#TEXT') return false;
    return (sel.match(/:not\([^)]*\)|\[[^\]]*\]|[.#]?[\w-]+/g) ?? []).every((t) => {
      if (t.startsWith(':not(')) return !this.#matchesOne(t.slice(5, -1));
      if (t[0] === '[') { const [, k, v] = t.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/); return v === undefined ? k in this.attrs : this.attrs[k] === v; }
      if (t[0] === '.') return this.classList.contains(t.slice(1));
      return t[0] === '#' ? this.id === t.slice(1) : this.tagName === t.toUpperCase();
    });
  }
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
    contains: (n) => html.contains(n), querySelector: (s) => html.querySelector(s), querySelectorAll: (s) => html.querySelectorAll(s), getElementById: (id) => html.querySelector(`#${id}`),
  });
  // Focus falls back to <body> when the focused node leaves the page, as in browsers.
  let active = body;
  Object.defineProperty(document, 'activeElement', { get: () => (html.contains(active) ? active : body), set: (el) => { active = el; } });
  const window = Object.assign(new EventTarget(), { scrollY: 0, scrollTo() {}, scrollBy() {}, innerWidth: 1280, innerHeight: 900 });
  const store = new Map();
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const location = { reloads: 0, reload() { this.reloads++; } };
  for (const [k, v] of Object.entries({ document, window, localStorage, location, Node: FakeNode, BroadcastChannel: undefined, requestAnimationFrame: (fn) => setTimeout(fn, 0), cancelAnimationFrame: (t) => clearTimeout(t), matchMedia: () => ({ matches: true }) })) {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  return { document, window, body, localStorage, location };
}
/** An event with extra fields (key, persisted, ...). */
export const ev = (type, props = {}) => Object.assign(new Event(type, { cancelable: true, bubbles: !!props.bubbling }), props);
