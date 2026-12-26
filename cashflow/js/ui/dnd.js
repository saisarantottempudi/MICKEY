// Moving a task card by mouse, touch or keyboard. All three drive one pure state machine
// (nextDndState); createDnd is the thin DOM layer around it.
//
// Keyboard, on a card's handle: Space picks up, arrows move, Space (or Enter) drops, Escape cancels.
// Touch: from the handle only, the one element with touch-action: none, so the rest of a card still
// scrolls the page. Mouse: from anywhere on the card.
// Nothing is written until the drop, and the page is not rebuilt during a drag (see holdRender in
// board-view.js), so a sync landing halfway can't pull the card from under the finger.
import { motionOn } from '../motion.js';
import { h } from './dom.js';
import { short } from './todos-text.js';

const IDLE = Object.freeze({ phase: 'idle' });
const clamp = (n, max) => Math.max(0, Math.min(n, max));
const colOf = (s, id = s.at.columnId) => s.columns.find((c) => c.id === id);
const spot = (s, at) => `${colOf(s, at.columnId).name}, position ${at.index + 1} of ${colOf(s, at.columnId).ids.length + 1}`;

export const movedText = (title, column, position, total) => `Moved “${short(title)}” to ${column}, position ${position} of ${total}`;

/**
 * state {phase: 'idle'} or {phase: 'dragging', taskId, title, columns, from, at: {columnId, index}};
 * columns are [{id, name, ids}] as shown on screen, and at.index counts without the task itself.
 * event {type: 'pickup', taskId, title, columns, pointer?} | {type: 'over', columnId, index}
 *   | {type: 'up' | 'down' | 'left' | 'right' | 'drop' | 'cancel'}.
 * A step may add say (to announce) and, on a drop somewhere new, move {taskId, columnId, beforeId,
 * afterId} (the tasks directly above and below, as store.moveTask takes them). The final position of a
 * move is announced once it is saved, not here.
 */
export function nextDndState(state, event) {
  if (state.phase !== 'dragging') {
    if (event.type !== 'pickup') return IDLE;
    const { taskId, title, pointer = false } = event;
    const home = event.columns.find((c) => c.ids.includes(taskId));
    if (!home) return IDLE;
    const at = { columnId: home.id, index: home.ids.indexOf(taskId) };
    const s = { phase: 'dragging', taskId, title, from: at, at, columns: event.columns.map((c) => ({ ...c, ids: c.ids.filter((id) => id !== taskId) })) };
    return pointer ? s : { ...s, say: `Picked up “${short(title)}”. ${spot(s, at)}. Arrow keys move it, Space drops it, Escape cancels.` };
  }
  const { say: _s, ...s } = state;
  const i = s.columns.findIndex((c) => c.id === s.at.columnId);
  const col = s.columns[i];
  const go = (at) => { const n = { ...s, at }; return { ...n, say: `${spot(n, at)}.` }; };
  switch (event.type) {
    case 'up': return s.at.index > 0 ? go({ ...s.at, index: s.at.index - 1 }) : { ...s, say: `Already at the top of ${col.name}.` };
    case 'down': return s.at.index < col.ids.length ? go({ ...s.at, index: s.at.index + 1 }) : { ...s, say: `Already at the bottom of ${col.name}.` };
    case 'left': case 'right': {
      const to = s.columns[i + (event.type === 'left' ? -1 : 1)];
      if (!to) return { ...s, say: `${col.name} is the ${event.type === 'left' ? 'first' : 'last'} column.` };
      return go({ columnId: to.id, index: clamp(s.at.index, to.ids.length) });
    }
    case 'over': {
      const to = colOf(s, event.columnId);
      return to ? { ...s, at: { columnId: to.id, index: clamp(event.index, to.ids.length) } } : s;
    }
    case 'cancel': return { ...IDLE, say: `Move cancelled. “${short(s.title)}” is still in ${spot(s, s.from)}.` };
    case 'drop': {
      const { columnId, index } = s.at;
      if (columnId === s.from.columnId && index === s.from.index) return { ...IDLE, say: `“${short(s.title)}” stays in ${spot(s, s.at)}.` };
      return { ...IDLE, move: { taskId: s.taskId, columnId, beforeId: col.ids[index - 1] ?? null, afterId: col.ids[index] ?? null } };
    }
    default: return s;
  }
}

// ---------------------------------------------------------------- geometry (pure)
/** Where y falls among cards with these vertical middles, top to bottom. */
export const dropIndex = (middles, y) => middles.filter((m) => m < y).length;
/** Index of the column under x, else the closest one. */
export function nearestColumn(rects, x) {
  const far = rects.map((r) => Math.max(r.left - x, x - r.right, 0));
  return far.indexOf(Math.min(...far));
}
const EDGE = 56;
const MAX_SPEED = 16;
/** Pixels to scroll per frame when the pointer is close to (or past) an edge. */
export function edgeSpeed(p, start, end) {
  const past = p < start + EDGE ? p - (start + EDGE) : p > end - EDGE ? p - (end - EDGE) : 0;
  return Math.sign(past) * Math.min(MAX_SPEED, Math.ceil((Math.abs(past) / EDGE) * MAX_SPEED));
}

// ---------------------------------------------------------------- DOM
const START_PX = 5;
const KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', ' ': 'drop', Enter: 'drop', Escape: 'cancel' };

/**
 * One drag at a time over one board. root holds [data-column] lists of [data-task] cards, each with a
 * .task-grip. columns() -> [{id, name, ids}] and titleOf(id) describe what is on screen.
 * onMove(taskId, {columnId, beforeId, afterId}) may return a promise; onEnd runs after it settles (also
 * after a cancel). Returns {active(), cancel(quiet)}.
 */
export function createDnd({ root, scroller, columns, titleOf, onMove, announce, onEnd = () => {} }) {
  let state = IDLE;
  let mode = null; // 'key' | 'pointer'
  let card = null;
  let press = null; // pointer down, not moved far enough yet
  let ghost = null;
  let frame = 0;
  let swallowClick = false;
  const point = { x: 0, y: 0 };
  const marker = h('li', { class: 'drop-marker', 'aria-hidden': 'true' });

  const listOf = (id) => [...root.querySelectorAll('[data-column]')].find((l) => l.getAttribute('data-column') === id);
  const othersIn = (list) => [...list.children].filter((c) => c.getAttribute('data-task') !== null && c !== card);

  function step(event) {
    const was = state;
    state = nextDndState(state, event);
    if (state.say) announce(state.say);
    if (state.phase === 'dragging') { paint(was); return; }
    if (was.phase !== 'dragging') return;
    const { move } = state;
    state = IDLE;
    clear();
    if (!move) { onEnd(); return; }
    const { taskId, ...to } = move;
    Promise.resolve(onMove(taskId, to)).finally(onEnd);
  }
  function paint(was) {
    root.classList.add('is-dragging');
    card.classList.add('is-lifted');
    if (was.at === state.at) return;
    const list = listOf(state.at.columnId);
    const before = [...root.querySelectorAll('[data-task]')].filter((c) => c !== card).map((c) => [c, c.getBoundingClientRect?.().top]);
    list.insertBefore(marker, othersIn(list)[state.at.index] ?? null);
    if (card.offsetHeight) marker.style.height = `${card.offsetHeight}px`; // a gap the size of the card
    if (motionOn()) for (const [c, top] of before) {
      const dy = top - c.getBoundingClientRect().top;
      if (dy) c.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
    }
    if (mode === 'key') marker.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  }
  function clear() {
    cancelAnimationFrame(frame);
    marker.remove();
    ghost?.remove();
    ghost = null;
    root.classList.remove('is-dragging');
    card?.classList.remove('is-lifted');
    card = null;
    press = null;
    mode = null;
    unlisten();
  }
  const cancel = () => { if (state.phase === 'dragging') step({ type: 'cancel' }); else if (press) clear(); };
  const pickup = (el, how) => {
    card = el;
    mode = how;
    const taskId = el.getAttribute('data-task');
    step({ type: 'pickup', taskId, title: titleOf(taskId), columns: columns(), pointer: how === 'pointer' });
    if (state.phase !== 'dragging') clear();
  };

  // ---- keyboard
  root.addEventListener('keydown', (e) => {
    const grip = e.target.closest?.('.task-grip');
    if (!grip || e.altKey || e.ctrlKey || e.metaKey) return;
    if (state.phase !== 'dragging') {
      if (e.key !== ' ' || e.repeat || press) return; // Enter clicks the handle: the Move to… menu
      e.preventDefault();
      listen();
      pickup(grip.closest('[data-task]'), 'key');
    } else if (mode === 'key' && KEYS[e.key]) {
      e.preventDefault();
      if (!(e.repeat && KEYS[e.key] === 'drop')) step({ type: KEYS[e.key] });
    }
  });
  // Some browsers click a button on the keyup of Space even when its keydown was handled.
  root.addEventListener('keyup', (e) => { if (e.key === ' ' && e.target.closest?.('.task-grip')) e.preventDefault(); });
  root.addEventListener('focusout', () => { if (mode === 'key') cancel(); });

  // ---- pointer
  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.ctrlKey || !e.isPrimary || press || state.phase === 'dragging') return;
    const el = e.target.closest('[data-task]');
    if (!el || e.target.closest('.task-move') || (e.pointerType !== 'mouse' && !e.target.closest('.task-grip'))) return;
    swallowClick = false;
    press = { el, id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY };
    listen();
  });
  root.addEventListener('click', (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  function lift() {
    const { el, id, x, y } = press;
    const r = el.getBoundingClientRect();
    ghost = el.cloneNode(true);
    for (const n of [ghost, ...ghost.querySelectorAll('[id]')]) n.removeAttribute('id');
    ghost.removeAttribute('data-task');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.setAttribute('inert', '');
    ghost.classList.add('is-ghost');
    Object.assign(ghost.style, { width: `${r.width}px`, left: `${r.left - x}px`, top: `${r.top - y}px` });
    try { root.setPointerCapture(id); } catch { /* the pointer is already gone */ }
    window.getSelection?.()?.removeAllRanges();
    pickup(el, 'pointer');
    if (state.phase !== 'dragging') return;
    root.append(ghost); // inside the page, so the lock screen takes it away with everything else
    frame = requestAnimationFrame(scrollStep);
  }
  function track() {
    ghost.style.transform = `translate(${point.x}px, ${point.y}px)`;
    const lists = [...root.querySelectorAll('[data-column]')];
    const list = lists[nearestColumn(lists.map((l) => l.getBoundingClientRect()), point.x)];
    const middles = othersIn(list).map((c) => { const r = c.getBoundingClientRect(); return (r.top + r.bottom) / 2; });
    const index = dropIndex(middles, point.y);
    const columnId = list.getAttribute('data-column');
    if (columnId !== state.at.columnId || index !== state.at.index) step({ type: 'over', columnId, index });
  }
  function scrollStep() {
    if (state.phase !== 'dragging' || mode !== 'pointer') return;
    if (!root.isConnected) { cancel(); return; }
    const box = scroller.getBoundingClientRect();
    const dx = edgeSpeed(point.x, Math.max(0, box.left), Math.min(window.innerWidth, box.right));
    const dy = edgeSpeed(point.y, 0, window.innerHeight);
    if (dx) scroller.scrollLeft += dx;
    if (dy) window.scrollBy(0, dy);
    if (dx || dy) track();
    frame = requestAnimationFrame(scrollStep);
  }
  function onPointerMove(e) {
    if (!press || e.pointerId !== press.id) return;
    if (e.pointerType === 'mouse' && !(e.buttons & 1)) { cancel(); return; } // let go where we couldn't see it
    point.x = e.clientX;
    point.y = e.clientY;
    if (state.phase !== 'dragging') {
      if (Math.hypot(point.x - press.x, point.y - press.y) < START_PX) return;
      lift();
      if (state.phase !== 'dragging') return;
    }
    e.preventDefault();
    track();
  }
  function onPointerUp(e) {
    if (!press || e.pointerId !== press.id) return;
    if (state.phase !== 'dragging') { clear(); return; }
    swallowClick = true; // the click that follows belongs to the drag
    setTimeout(() => { swallowClick = false; }, 50);
    step({ type: 'drop' });
  }
  const onPointerCancel = (e) => { if (press && e.pointerId === press.id) cancel(); };
  // A mouse menu takes the pointerup with it. On touch it is only the long press that Android adds to a hold.
  const onMenu = (e) => { if (press && press.type !== 'mouse') e.preventDefault(); else cancel(); };
  const onEscape = (e) => { if (mode === 'pointer' && e.key === 'Escape') { e.preventDefault(); cancel(); } };
  const onHidden = () => { if (document.visibilityState === 'hidden') cancel(); };

  const LISTENERS = [
    [window, 'pointermove', onPointerMove], [window, 'pointerup', onPointerUp], [window, 'pointercancel', onPointerCancel],
    [window, 'contextmenu', onMenu], [window, 'blur', cancel],
    [window, 'hashchange', cancel], [document, 'keydown', onEscape, true], [document, 'visibilitychange', onHidden],
  ];
  let listening = false;
  function listen() { if (!listening) for (const [t, ...a] of LISTENERS) t.addEventListener(...a); listening = true; }
  function unlisten() { if (listening) for (const [t, ...a] of LISTENERS) t.removeEventListener(...a); listening = false; }

  return {
    /** True while a drag is really going on. One whose card left the page or lost focus is ended here. */
    active() {
      if (state.phase === 'dragging' && (!document.contains(root) || (mode === 'key' && !card.contains(document.activeElement)))) cancel();
      return state.phase === 'dragging';
    },
    cancel,
  };
}
