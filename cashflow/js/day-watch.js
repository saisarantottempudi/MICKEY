// A new day while the app stays open. Views show and count by the date they were drawn on, and coming back
// to the app draws nothing by itself, so this asks for a redraw when the local date has changed: on return
// to the app, at midnight, and once a minute in case the device slept through both.
//
// The redraw is an ordinary one: the render gate holds it while the app is locked (unlocking draws) or a
// card is being dragged, and it never touches an open sheet (sheets live outside <main>). Writes don't rely
// on it: they ask for the date themselves.
import { today as localToday } from './format.js';

const CHECK_MS = 60000;

/** Milliseconds from now (a Date) to the next local midnight. */
export const msToMidnight = (now) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1) - now;

/** render(): draws the screen again. Returns {seen(day): a view was drawn for that day, start()}. */
export function createDayWatch({
  render, today = localToday, now = () => new Date(), win = window, doc = document,
  setTimeout = globalThis.setTimeout.bind(globalThis), clearTimeout = globalThis.clearTimeout.bind(globalThis), setInterval = globalThis.setInterval.bind(globalThis),
}) {
  let day = null;
  let timer = null;
  function check() {
    clearTimeout(timer);
    timer = setTimeout(check, msToMidnight(now()));
    const d = today();
    if (day === null || d === day) return;
    day = d; // asked for once
    render();
  }
  return {
    seen(d) { day = d; },
    start() {
      doc.addEventListener('visibilitychange', () => { if (doc.visibilityState !== 'hidden') check(); });
      win.addEventListener('pageshow', check);
      setInterval(check, CHECK_MS);
      check();
    },
  };
}
