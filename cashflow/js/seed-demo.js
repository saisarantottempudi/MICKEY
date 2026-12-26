// Demo data only: entirely fake, every record isDemo:true. No I/O, no timestamps (the store stamps them).
// Recurring rules are never materialised as future entries; past occurrences carry recurringId so the
// forecast excludes them from the variable-spend average.
import { addDays, addMonths } from './format.js';
import { DEFAULT_COLUMNS, SPACE_ICONS, TODO_COLORS, orderBetween } from './todos.js';

const GBP_INR = 105; // fake demo rate, INR per GBP

const dom = (iso) => Math.min(28, Number(iso.slice(8, 10)));

export function demoData(todayIso) {
  const A = { uk: 'demo-acc-uk', in: 'demo-acc-in', card: 'demo-acc-card', later: 'demo-acc-later', fd: 'demo-acc-fd', pot: 'demo-acc-pot', cash: 'demo-acc-cash', flat: 'demo-acc-flat' };
  const d = (o) => ({ isDemo: true, ...o });

  const accounts = [
    d({ id: A.uk, name: 'Demo UK Current', type: 'current', currency: 'GBP', openingBalance: 250000 }),
    d({ id: A.in, name: 'Demo India Savings', type: 'savings', currency: 'INR', openingBalance: 30000000, rateAPR: 3.5 }),
    d({ id: A.card, name: 'Demo Card', type: 'credit_card', currency: 'GBP', openingBalance: 0, creditLimit: 300000,
      statementDay: dom(addDays(todayIso, -10)), dueDay: dom(addDays(todayIso, 10)) }),
    d({ id: A.later, name: 'Demo Pay-later', type: 'pay_later', currency: 'GBP', openingBalance: -12000,
      instalments: [10, 40, 55].map((n) => ({ amount: 4000, dueDate: addDays(todayIso, n), paid: false })) }),
    d({ id: A.fd, name: 'Demo FD', type: 'deposit', currency: 'INR', openingBalance: 50000000, rateAPR: 7,
      maturityDate: addMonths(todayIso, 6), maturesToAccountId: A.in }),
    d({ id: A.pot, name: 'Demo Pot', type: 'pot', currency: 'GBP', openingBalance: 120000, parentId: A.uk }),
    d({ id: A.cash, name: 'Demo Cash', type: 'cash', currency: 'GBP', openingBalance: 8000 }),
    d({ id: A.flat, name: 'Demo Flat Share', type: 'shared', currency: 'GBP', openingBalance: 0 }),
  ];

  const start = addMonths(todayIso, -4);
  const rules = [
    d({ id: 'demo-rule-salary', kind: 'income', accountId: A.uk, amount: 280000, currency: 'GBP', frequency: 'monthly',
      dayOfMonth: 25, startDate: start, categoryId: 'salary', note: 'Demo salary' }),
    d({ id: 'demo-rule-rent', kind: 'spend', accountId: A.uk, amount: 95000, currency: 'GBP', frequency: 'monthly',
      dayOfMonth: 1, startDate: start, categoryId: 'rent-housing', note: 'Demo rent' }),
    d({ id: 'demo-rule-sub', kind: 'spend', accountId: A.uk, amount: 999, currency: 'GBP', frequency: 'monthly',
      dayOfMonth: 12, startDate: start, categoryId: 'subscriptions', note: 'Demo streaming' }),
  ];

  const entries = [];
  let n = 0;
  const add = (o) => entries.push(d({ id: `demo-entry-${++n}`, ...o }));

  // Past occurrences of each rule, linked by recurringId.
  for (let m = addMonths(start, 0).slice(0, 7); m <= todayIso.slice(0, 7); m = addMonths(`${m}-01`, 1).slice(0, 7)) {
    for (const r of rules) {
      const date = addMonths(`${m}-${String(r.dayOfMonth).padStart(2, '0')}`, 0);
      if (date < r.startDate || date > todayIso) continue;
      add({ kind: r.kind, date, accountId: r.accountId, amount: r.amount, currency: r.currency,
        categoryId: r.categoryId, note: r.note, recurringId: r.id });
    }
  }

  // Variable spend: ~4 months, 30-day blocks, amounts vary a little per block.
  const spends = [
    [A.uk, 'groceries', 6200, 'GBP', 2], [A.uk, 'groceries', 5400, 'GBP', 9], [A.uk, 'groceries', 7100, 'GBP', 17],
    [A.uk, 'transport', 4500, 'GBP', 5], [A.uk, 'phone-internet', 3000, 'GBP', 14], [A.uk, 'bills-utilities', 7800, 'GBP', 20],
    [A.uk, 'health', 1800, 'GBP', 11], [A.cash, 'takeout', 1600, 'GBP', 7],
    [A.card, 'shopping', 8900, 'GBP', 3], [A.card, 'entertainment', 3200, 'GBP', 8], [A.card, 'travel', 12500, 'GBP', 15],
    [A.card, 'electronics', 6400, 'GBP', 22], [A.card, 'gifts', 2800, 'GBP', 26],
    [A.in, 'groceries', 320000, 'INR', 4], [A.in, 'family-support', 1000000, 'INR', 12], [A.in, 'transport', 85000, 'INR', 18],
    [A.in, 'takeout', 120000, 'INR', 24], [A.in, 'education', 450000, 'INR', 28],
  ];
  for (let k = 0; k < 4; k++) {
    spends.forEach(([accountId, categoryId, amount, currency, off], i) => {
      const date = addDays(todayIso, -(k * 30 + off));
      if (date < start) return;
      add({ kind: 'spend', date, accountId, amount: Math.round(amount * (1 + ((k + i) % 3) * 0.1)), currency, categoryId });
    });
  }

  // One cross-currency transfer (UK current -> India savings) and one pot top-up.
  add({ kind: 'transfer', date: addDays(todayIso, -35), accountId: A.uk, toAccountId: A.in, amount: 50000, currency: 'GBP',
    toAmount: 50000 * GBP_INR, rate: GBP_INR, note: 'Demo remittance' });
  add({ kind: 'transfer', date: addDays(todayIso, -20), accountId: A.uk, toAccountId: A.pot, amount: 20000, currency: 'GBP',
    toAmount: 20000, note: 'Demo pot top-up' });

  // Shared flat bills (Splitwise-style): I paid a £90 shop split three ways (my £30 is spend, the
  // flatmates' £60 a transfer into the shared account, linked by splitGroup); a flatmate paid the
  // energy bill (my £25.50 share is spend from the shared account); one flatmate paid me £20 back.
  // Balance: 60.00 - 25.50 - 20.00 = £14.50 they owe me.
  add({ kind: 'spend', date: addDays(todayIso, -6), accountId: A.uk, amount: 3000, currency: 'GBP', categoryId: 'groceries',
    note: 'Demo flat shop', splitGroup: 'demo-split-1' });
  add({ kind: 'transfer', date: addDays(todayIso, -6), accountId: A.uk, toAccountId: A.flat, amount: 6000, currency: 'GBP',
    note: 'Demo flat shop', splitGroup: 'demo-split-1' });
  add({ kind: 'spend', date: addDays(todayIso, -13), accountId: A.flat, amount: 2550, currency: 'GBP', categoryId: 'bills-utilities',
    note: 'Demo flat energy, my share' });
  add({ kind: 'transfer', date: addDays(todayIso, -3), accountId: A.flat, toAccountId: A.uk, amount: 2000, currency: 'GBP',
    note: 'Demo settle up' });

  const goals = [
    d({ id: 'demo-goal-move', name: 'Move fund', targetAmount: 300000, currency: 'GBP', targetDate: addMonths(todayIso, 8), accountIds: [A.pot] }),
  ];

  const { habits, habitLogs } = demoHabits(todayIso, d);
  return { accounts, entries, rules, goals, habits, habitLogs, ...demoTodos(todayIso, d) };
}

/**
 * Generic demo habits with about 40 days of ticks, so streaks and the heatmap have something to show.
 * Today is left unticked (the tick button is the first thing to try).
 */
function demoHabits(todayIso, d) {
  const H = { walk: 'demo-habit-walk', gym: 'demo-habit-gym', nospend: 'demo-habit-nospend', save: 'demo-habit-save' };
  const habits = [
    d({ id: H.walk, name: 'Demo daily walk', icon: 'walk', kind: 'manual', startDate: addDays(todayIso, -40), schedule: { type: 'daily' } }),
    d({ id: H.gym, name: 'Demo gym 3×/week', icon: 'dumbbell', kind: 'manual', startDate: addDays(todayIso, -40), schedule: { type: 'perWeek', times: 3 } }),
    d({ id: H.nospend, name: 'Demo no-spend day', icon: 'coin', kind: 'auto', startDate: addDays(todayIso, -30), rule: { template: 'no_spend_day', params: {} } }),
    d({ id: H.save, name: 'Demo save monthly', icon: 'leaf', kind: 'auto', startDate: `${addMonths(todayIso, -2).slice(0, 7)}-01`,
      rule: { template: 'save_monthly', params: { amount: 15000, currency: 'GBP' } } }),
  ];
  const habitLogs = [];
  const tick = (habitId, date) => habitLogs.push(d({ id: `${habitId}:${date}`, habitId, date }));
  for (let i = 40; i >= 1; i--) {
    const date = addDays(todayIso, -i);
    if (i !== 12 && i !== 27 && i !== 28) tick(H.walk, date); // a couple of misses
    // Gym: Mondays, Wednesdays and Fridays, except one week that only made two.
    const dow = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    if ([0, 2, 4].includes(dow) && !(i >= 15 && i <= 21 && dow === 4)) tick(H.gym, date);
  }
  return { habits, habitLogs };
}

/** One generic space with one board and five tasks: overdue, today, later, undated and done. */
function demoTodos(todayIso, d) {
  const spaces = [d({ id: 'demo-space', name: 'Demo space', icon: SPACE_ICONS[0], color: TODO_COLORS[0], order: orderBetween(null, null) })];
  const labels = [{ id: 'quick', name: 'Quick', color: 'green' }, { id: 'waiting', name: 'Waiting', color: 'orange' }];
  const boards = [d({ id: 'demo-board', spaceId: 'demo-space', name: 'Demo board', columns: DEFAULT_COLUMNS(), labels, order: orderBetween(null, null) })];
  const tasks = [];
  const add = (o) => tasks.push(d({ id: `demo-task-${tasks.length + 1}`, boardId: 'demo-board', columnId: 'todo', notes: '', priority: 'none', labelIds: [],
    checklist: [], order: orderBetween(tasks.at(-1)?.order ?? null, null), ...o }));
  add({ title: 'Return library books', due: addDays(todayIso, -1), priority: 'high', labelIds: ['quick'] });
  add({ title: 'Plan the week', due: todayIso, dueTime: '18:00', priority: 'medium' });
  add({ title: 'Pack for a weekend trip', columnId: 'doing', due: addDays(todayIso, 4), labelIds: ['waiting'],
    checklist: [{ id: 'item-1', text: 'Charger', done: true }, { id: 'item-2', text: 'Water bottle', done: false }] });
  add({ title: 'Sort old photos', priority: 'low' });
  add({ title: 'Water the plants', columnId: 'done', due: addDays(todayIso, -2), doneAt: `${addDays(todayIso, -2)}T09:00:00.000Z` });
  return { spaces, boards, tasks };
}

/**
 * Demo data minus any demo habit (and its ticks) whose name a live habit already uses, and without the
 * demo space (and everything in it) if a live space already has its name.
 */
export function withoutNameClashes(data, liveHabits, liveSpaces) {
  const names = (list) => new Set((list ?? []).map((x) => String(x.name ?? '').trim().toLowerCase()));
  const taken = names(liveHabits);
  const spaceNames = names(liveSpaces);
  const clash = data.spaces.some((x) => spaceNames.has(x.name.toLowerCase()));
  const habits = data.habits.filter((h) => !taken.has(h.name.toLowerCase()));
  const keep = new Set(habits.map((h) => h.id));
  return { ...data, habits, habitLogs: data.habitLogs.filter((l) => keep.has(l.habitId)), ...(clash ? { spaces: [], boards: [], tasks: [] } : {}) };
}
