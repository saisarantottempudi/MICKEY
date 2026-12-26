// Habit detail sheet: streak figures, the heatmap and, for manual habits, the last 14 days as toggle
// buttons (tap a day to tick or untick it, with Undo). The sheet subscribes to the store so it stays
// current while open (and unsubscribes when closed), per the re-render rule in dom.js.
import { h, icon, openSheet, toast } from './dom.js';
import { habitStats, habitData } from '../habits.js';
import { habitCard, editableDays } from './habits-vm.js';
import { heatmap } from './habit-heatmap.js';
import { flameIcon } from './habit-icons.js';
import { openHabitSheet } from './habit-sheet.js';
import { today as localToday } from '../format.js';
import { refocusOpener } from './entry-sheet-parts.js';

const fmt = (iso, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T00:00:00Z`));

export function openHabitDetail(store, habit) {
  const opener = document.activeElement;
  let today = localToday(); // of the last paint
  const body = h('div', { class: 'habit-detail' });
  let close = () => {};

  async function toggle(day) {
    const next = !day.ticked;
    try { await store.setHabitDone(habit.id, day.date, next); } catch { toast('Couldn’t save that. Try again.'); return; }
    const when = day.date === localToday() ? 'today' : fmt(day.date, { weekday: 'long', day: 'numeric', month: 'short' });
    toast(next ? `Ticked ${when}` : `Unticked ${when}`, {
      action: { label: 'Undo', onClick: () => store.setHabitDone(habit.id, day.date, day.ticked).catch(() => toast('Couldn’t undo that.')) },
    });
  }

  function paint() {
    const rec = store.state.habits.find((x) => x.id === habit.id);
    if (!rec) { close(); return; }
    today = localToday();
    const focusedDate = document.activeElement?.dataset?.date;
    const c = habitCard(rec, habitStats(rec, habitData(store.state), today), store.state.settings);
    const days = rec.kind === 'manual' ? editableDays(rec, store.state.habitLogs, today) : [];
    body.replaceChildren(
      h('p', { class: 'habit-sched' }, h('span', { class: ['kind-tag', `is-${c.kind}`] }, c.kindLabel), h('span', null, c.scheduleText)),
      h('dl', { class: 'habit-stats' },
        h('div', { class: 'habit-stat habit-streak' }, h('dt', { class: 'visually-hidden' }, 'Current streak'), h('dd', null, c.stats.currentStreak > 0 && flameIcon(), c.streakText)),
        h('div', { class: 'habit-stat' }, h('dt', { class: 'visually-hidden' }, 'Best streak'), h('dd', null, c.bestText)),
        h('div', { class: 'habit-stat' }, h('dt', { class: 'visually-hidden' }, 'Today'), h('dd', null, c.status.label, c.status.detail && h('span', { class: 'muted' }, `, ${c.status.detail}`)))),
      heatmap(c.stats.last84, c.heatmapLabel),
      rec.kind === 'manual' && h('section', { class: 'past-days', 'aria-labelledby': 'past-days-title' },
        h('h3', { id: 'past-days-title', class: 'field-label' }, 'Last 14 days'),
        h('p', { class: 'field-help' }, 'Tap a day to tick or untick it.'),
        h('ul', { class: 'day-grid' }, days.map((d) => h('li', null, h('button', {
          type: 'button', class: 'day-btn', 'aria-pressed': String(d.ticked), disabled: !d.editable, dataset: { date: d.date },
          'aria-label': `${fmt(d.date, { weekday: 'long', day: 'numeric', month: 'long' })}${d.editable ? '' : ', not scheduled'}`,
          onClick: () => toggle(d),
        }, h('span', { class: 'day-name', 'aria-hidden': 'true' }, d.date === today ? 'Today' : fmt(d.date, { weekday: 'short' })),
        h('span', { class: 'day-num', 'aria-hidden': 'true' }, fmt(d.date, { day: 'numeric' }))))))),
      h('div', { class: 'foot-actions' },
        h('button', { type: 'button', class: 'btn', onClick: () => { close(); openHabitSheet(store, rec); } }, icon('edit', { size: 18 }), 'Edit habit')));
    if (focusedDate) body.querySelector(`[data-date="${focusedDate}"]`)?.focus({ preventScroll: true });
  }

  const unsub = store.subscribe(() => paint());
  paint();
  const restore = refocusOpener(opener);
  close = openSheet(body, { title: habit.name, onClose: () => { unsub(); restore(); } });
  return close;
}
