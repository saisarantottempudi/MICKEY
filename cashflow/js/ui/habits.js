// Habits screen (#/habits). DOM only: figures come from habitsViewModel (habits-vm.js). Forms and the
// per-habit detail (past 14 days) live in sheets (habit-sheet.js, habit-detail.js).
import { h, icon, toast } from './dom.js';
import { habitsViewModel, STARTERS } from './habits-vm.js';
import { habitIcon, flameIcon } from './habit-icons.js';
import { heatmap, heatLegend } from './habit-heatmap.js';
import { openHabitSheet } from './habit-sheet.js';
import { openHabitDetail } from './habit-detail.js';
import { today as localToday } from '../format.js';

let showArchived = false; // survives re-renders, not reloads

export function render(ctx) {
  const { store, today } = ctx;
  // Archived cards are always rendered and only hidden, so "Show archived" works in place.
  const vm = habitsViewModel(store.state, today, { showArchived: true });
  const activeCount = vm.cards.filter((c) => !c.archived).length;
  const add = () => openHabitSheet(store);
  const head = h('header', { class: 'page-head' },
    h('div', { class: 'page-title' }, h('h1', null, 'Habits')),
    !vm.isEmpty && h('button', { type: 'button', class: 'btn btn-primary', 'aria-haspopup': 'dialog', onClick: add },
      icon('plus', { size: 20 }), 'Add habit'));
  if (vm.isEmpty) return h('div', { class: 'habits' }, head, emptyState(store));
  return h('div', { class: 'habits' },
    head,
    activeCount === 0 && h('p', { class: 'muted' }, 'All your habits are archived.'),
    todayCard(vm.cards.filter((c) => !c.archived && c.stats.doneToday !== 'off')),
    h('ul', { class: 'habit-list' }, vm.cards.map((c) => {
      const li = card(c, store, today);
      li.hidden = c.archived && !showArchived;
      return li;
    })),
    h('div', { class: 'habit-foot' },
      heatLegend(),
      vm.archivedCount > 0 && h('button', {
        type: 'button', class: 'btn btn-small', 'aria-pressed': String(showArchived),
        onClick: (ev) => {
          showArchived = !showArchived;
          for (const li of document.querySelectorAll('.habit-card.is-archived')) li.hidden = !showArchived;
          ev.currentTarget.setAttribute('aria-pressed', String(showArchived));
        },
      }, 'Show archived habits', h('span', { class: 'muted' }, ` (${vm.archivedCount})`))),
    h('p', { class: 'ins-foot' }, 'Money habits count themselves from what you record, at today’s exchange rate. Streaks skip rest days, and today only counts against you once it’s over.'));
}

// Today at a glance, counted the same way as the Home card so the two never disagree.
function todayCard(items) {
  if (!items.length) return null;
  const done = items.filter((i) => i.status.tone === 'done').length;
  return h('section', { class: 'hero-card habit-today', 'aria-label': 'Today' },
    h('p', { class: 'hero-label' }, 'Today’s habits'),
    h('p', { class: 'hero-number' }, `${done} of ${items.length} done`),
    h('p', { class: 'hero-words' }, done === items.length ? 'All done for today.' : `${items.length - done} still to go.`));
}

/**
 * Tick / untick today, with Undo. Shared with the Home card. shownDay: the day the button was drawn for. If
 * it is over, its tick stays as it is and the press is about the day it is now.
 */
export async function toggleToday(store, habit, shown, shownDay, opener) {
  const today = localToday();
  const ticked = today === shownDay ? shown : store.state.habitLogs.some((l) => l.habitId === habit.id && l.date === today && !l.deletedAt);
  const next = !ticked;
  try { await store.setHabitDone(habit.id, today, next, today); } catch { toast('Couldn’t save that. Try again.'); return; }
  toast(next ? `${habit.name}: done today` : `${habit.name}: unticked`, {
    returnTo: opener,
    action: {
      label: 'Undo',
      onClick: () => store.setHabitDone(habit.id, today, ticked).catch(() => toast('Couldn’t undo that.')),
    },
  });
}

export function tickButton(c, store, today, { small = false } = {}) {
  return h('button', {
    type: 'button', class: ['tick-btn', small && 'is-small'], 'aria-pressed': String(c.ticked),
    'aria-label': `Done today: ${c.name}`,
    onClick: (ev) => toggleToday(store, c, c.ticked, today, ev.currentTarget),
  }, h('svg', { viewBox: '0 0 24 24', width: small ? 22 : 26, height: small ? 22 : 26, 'aria-hidden': 'true', class: 'tick-mark' },
    h('circle', { class: 'tick-ring', cx: 12, cy: 12, r: 10 }),
    h('path', { class: 'tick-check', d: 'M7.5 12.5l3 3 6-6.5' })));
}

function card(c, store, today) {
  const titleId = `habit-${c.id}`;
  const st = c.stats;
  const ticked = st.tickedToday;
  const isManual = c.kind === 'manual';
  const open = () => { const rec = store.state.habits.find((x) => x.id === c.id); if (rec) openHabitDetail(store, rec); };
  return h('li', { dataset: { motion: `habit-${c.id}` }, class: ['habit-card', 'panel', c.archived && 'is-archived'], 'aria-labelledby': titleId },
    h('div', { class: 'habit-top' },
      h('span', { class: 'habit-glyph', 'aria-hidden': 'true' }, habitIcon(c.icon, { size: 22 })),
      h('div', { class: 'habit-title' },
        h('h2', { id: titleId }, c.name),
        h('p', { class: 'habit-sched' },
          h('span', { class: ['kind-tag', `is-${c.kind}`] }, c.kindLabel),
          c.archived && h('span', { class: 'kind-tag' }, 'Archived'),
          h('span', null, c.scheduleText))),
      isManual && !c.archived && st.doneToday !== 'off'
        ? tickButton({ id: c.id, name: c.name, ticked }, store, today)
        : h('p', { class: ['habit-status', `is-${c.status.tone}`] }, c.status.label)),
    c.status.detail && h('p', { class: 'habit-detail-line muted' }, c.status.detail),
    h('dl', { class: 'habit-stats' },
      h('div', { class: 'habit-stat habit-streak' }, h('dt', { class: 'visually-hidden' }, 'Current streak'),
        h('dd', null, st.currentStreak > 0 && flameIcon(), c.streakText)),
      h('div', { class: 'habit-stat' }, h('dt', { class: 'visually-hidden' }, 'Best streak'), h('dd', null, c.bestText)),
      h('div', { class: 'habit-stat' }, h('dt', { class: 'visually-hidden' }, 'Last 30 days'),
        h('dd', null, c.completionKnown ? `${c.completionText} of the last 30 days` : 'Nothing to score yet'))),
    heatmap(st.last84, c.heatmapLabel),
    h('div', { class: 'habit-actions' },
      h('button', { type: 'button', class: 'btn btn-small', 'aria-haspopup': 'dialog', 'aria-label': `${isManual ? 'Days and details' : 'Details'}: ${c.name}`, onClick: open },
        icon(isManual ? 'calendar' : 'info', { size: 18 }), isManual ? 'Past days' : 'Details'),
      h('button', {
        type: 'button', class: 'btn btn-small', 'aria-haspopup': 'dialog', 'aria-label': `Edit ${c.name}`,
        onClick: () => { const rec = store.state.habits.find((x) => x.id === c.id); if (rec) openHabitSheet(store, rec); },
      }, icon('edit', { size: 18 }), 'Edit')));
}

function emptyState(store) {
  return h('section', { class: 'acc-empty habit-empty', 'aria-labelledby': 'habits-empty' },
    h('div', { class: 'placeholder-icon', 'aria-hidden': 'true' }, icon('habits', { size: 28 })),
    h('h2', { id: 'habits-empty', class: 'empty-title' }, 'No habits yet'),
    h('p', { class: 'empty-lede' }, 'Track things you tick off yourself, like a daily walk, or money habits that count themselves from what you record.'),
    h('ul', { class: 'starter-list' }, STARTERS.map((s) => h('li', null,
      h('button', {
        type: 'button', class: 'starter', 'aria-haspopup': 'dialog',
        onClick: () => openHabitSheet(store, null, s),
      },
      h('span', { class: 'habit-glyph', 'aria-hidden': 'true' }, habitIcon(s.icon, { size: 22 })),
      h('span', { class: 'starter-text' }, h('span', { class: 'starter-name' }, s.name), h('span', { class: 'muted' }, s.hint)),
      icon('plus', { size: 20 }))))),
    h('button', { type: 'button', class: 'btn', 'aria-haspopup': 'dialog', onClick: () => openHabitSheet(store) }, 'Start from scratch'));
}
