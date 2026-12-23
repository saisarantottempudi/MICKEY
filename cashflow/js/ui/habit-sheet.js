// Add / edit habit sheet. Adding starts with a type picker (tick it off yourself, or one of the money
// habits); the form follows in the same sheet. Validation is pure (habitFromForm in habits-vm.js);
// form state lives in this closure, so store notifications never touch what is being typed.
import { h, icon, chips, openSheet, toast } from './dom.js';
import { habitFromForm, TEMPLATE_INFO, DAY_NAMES } from './habits-vm.js';
import { habitIcon, HABIT_ICON_NAMES } from './habit-icons.js';
import { amountEchoFor } from './amount-echo.js';
import { categoriesFor } from '../categories.js';
import { amountText, today as localToday } from '../format.js';
import { HABIT_ICONS, HABIT_NAME_MAX, HABIT_TEMPLATES } from '../models.js';
import { SYMBOL, uid, refocusOpener } from './entry-sheet-parts.js';

const ERRORS = { DuplicateHabit: 'There’s already a habit with that name.', InvalidHabit: 'Some details aren’t valid. Check the form.' };

/** habit: a record to edit; preset: {name, icon, kind, template, scheduleType} to prefill a new one. */
export function openHabitSheet(store, habit = null, preset = null) {
  const opener = document.activeElement;
  const body = h('div', { class: 'habit-sheet' });
  let close = () => {};
  if (habit || preset) body.append(form(store, habit, preset ?? {}, () => close(), opener));
  else body.append(picker((choice) => {
    body.replaceChildren(form(store, null, choice, () => close(), opener));
    body.querySelector('input')?.focus();
  }));
  close = openSheet(body, { title: habit ? 'Edit habit' : 'New habit', onClose: refocusOpener(opener) });
  return close;
}

function picker(choose) {
  const option = (choice, glyph, title, text) => h('li', null, h('button', { type: 'button', class: 'type-option', onClick: () => choose(choice) },
    h('span', { class: 'habit-glyph', 'aria-hidden': 'true' }, habitIcon(glyph, { size: 22 })),
    h('span', { class: 'type-text' }, h('span', { class: 'type-title' }, title), h('span', { class: 'muted' }, text)),
    icon('chevron', { size: 20 })));
  return h('div', { class: 'type-picker' },
    h('h3', { class: 'type-group' }, 'Tick it off yourself'),
    h('ul', { class: 'type-list' }, option({ kind: 'manual' }, 'check', 'Habit you tick', 'Daily, on set days, or a few times a week.')),
    h('h3', { class: 'type-group' }, 'Money habits that count themselves'),
    h('ul', { class: 'type-list' }, HABIT_TEMPLATES.map((t) => option({ kind: 'auto', template: t, icon: 'coin' }, 'coin', TEMPLATE_INFO[t].title, TEMPLATE_INFO[t].description))));
}

function form(store, habit, preset, close, opener) {
  const today = localToday();
  const kind = habit?.kind ?? preset.kind ?? 'manual';
  const template = habit?.rule?.template ?? preset.template ?? null;
  const fields = kind === 'auto' ? TEMPLATE_INFO[template].fields : [];
  const p = habit?.rule?.params ?? {};
  const ids = { err: uid('hb-err'), name: uid('hb-name'), icon: uid('hb-icon'), date: uid('hb-date'), sched: uid('hb-sched'), days: uid('hb-days'), times: uid('hb-times'), amt: uid('hb-amt'), cur: uid('hb-cur'), cat: uid('hb-cat'), max: uid('hb-max') };
  const st = {
    icon: habit?.icon ?? preset.icon ?? (kind === 'auto' ? 'coin' : 'check'),
    scheduleType: habit?.schedule?.type ?? preset.scheduleType ?? 'daily',
    days: new Set(habit?.schedule?.days ?? [0, 1, 2, 3, 4]),
    times: String(habit?.schedule?.times ?? 3),
    currency: p.currency ?? (store.state.settings.displayCurrency === 'INR' ? 'INR' : 'GBP'),
  };
  let saving = false;

  const nameInput = h('input', { id: ids.name, class: 'input', type: 'text', maxlength: HABIT_NAME_MAX, autocomplete: 'off', placeholder: kind === 'auto' ? TEMPLATE_INFO[template].title : 'e.g. Read 10 pages', value: habit?.name ?? preset.name ?? (kind === 'auto' ? TEMPLATE_INFO[template].title : ''), autofocus: true, 'aria-describedby': ids.err, onInput: () => clearError() });
  const iconGroup = chips({
    labelledby: ids.icon, value: st.icon, className: 'icon-chips',
    options: HABIT_ICONS.map((id) => ({ value: id, label: '', icon: habitIcon(id, { size: 22 }), ariaLabel: HABIT_ICON_NAMES[id] })),
    onChange: (v) => { st.icon = v; clearError(); },
  });
  const dateInput = h('input', { id: ids.date, class: 'input', type: 'date', value: habit?.startDate ?? today, 'aria-describedby': ids.err, onInput: () => clearError() });

  // ---- manual: schedule
  const dayBtns = DAY_NAMES.map((name, i) => h('button', {
    type: 'button', class: 'day-toggle', 'aria-pressed': String(st.days.has(i)), 'aria-label': name,
    onClick: (ev) => { if (st.days.has(i)) st.days.delete(i); else st.days.add(i); ev.currentTarget.setAttribute('aria-pressed', String(st.days.has(i))); clearError(); },
  }, name.slice(0, 2)));
  const daysRow = h('div', { class: 'day-toggles', role: 'group', 'aria-labelledby': ids.days }, dayBtns);
  const timesGroup = chips({
    labelledby: ids.times, value: st.times, className: 'times-chips',
    options: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ value: String(n), label: String(n), ariaLabel: n === 1 ? 'Once a week' : `${n} times a week` })),
    onChange: (v) => { st.times = v; clearError(); },
  });
  const daysField = h('div', { class: 'field' }, h('p', { id: ids.days, class: 'field-label' }, 'Which days'), daysRow);
  const timesField = h('div', { class: 'field' }, h('p', { id: ids.times, class: 'field-label' }, 'Times a week'), timesGroup,
    h('p', { class: 'field-help' }, 'Any days you like; the week (Monday to Sunday) counts once you reach it.'));
  const paintSchedule = () => { daysField.hidden = st.scheduleType !== 'weekdays'; timesField.hidden = st.scheduleType !== 'perWeek'; };
  const schedGroup = chips({
    labelledby: ids.sched, value: st.scheduleType, className: 'seg-track',
    options: [{ value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Set days' }, { value: 'perWeek', label: 'Times a week' }],
    onChange: (v) => { st.scheduleType = v; paintSchedule(); clearError(); },
  });

  // ---- auto: params
  const sym = h('span', { class: 'input-sym', 'aria-hidden': 'true' }, SYMBOL[st.currency]);
  const amountInput = h('input', { id: ids.amt, class: 'input', type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00', value: p.amount ? amountText(p.amount) : '', 'aria-describedby': ids.err, onInput: () => clearError() });
  const echo = amountEchoFor(amountInput, () => st.currency);
  const curGroup = chips({
    labelledby: ids.cur, value: st.currency, className: 'seg-track cur-chips',
    options: [{ value: 'GBP', label: '£ Pounds' }, { value: 'INR', label: '₹ Rupees' }],
    onChange: (v) => { st.currency = v; sym.textContent = SYMBOL[v]; echo.update(); clearError(); },
  });
  const cats = categoriesFor(store.state.settings, 'spend', { includeHidden: true })
    .filter((c) => !c.hidden || c.id === p.categoryId).sort((a, b) => a.label.localeCompare(b.label));
  const needCat = fields.includes('maxCount');
  const catSelect = h('select', { id: ids.cat, class: 'input', 'aria-describedby': ids.err, onChange: () => clearError() },
    h('option', { value: '' }, needCat ? 'Choose a category' : 'All spending'),
    cats.map((c) => h('option', { value: c.id, selected: c.id === p.categoryId }, c.label)));
  const maxInput = h('input', { id: ids.max, class: 'input input-short', type: 'text', inputmode: 'numeric', autocomplete: 'off', value: p.maxCount != null ? String(p.maxCount) : '2', 'aria-describedby': ids.err, onInput: () => clearError() });
  const amountLabel = template === 'save_monthly' ? 'Save at least, each month' : 'Spend at most, each week';

  const errText = h('span');
  const errBox = h('p', { id: ids.err, class: 'form-error', 'aria-live': 'polite' }, errText);
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, habit ? 'Save changes' : 'Add habit');
  const archiveBtn = habit && h('button', { type: 'button', class: 'btn', onClick: () => archive() }, habit.archived ? 'Unarchive' : 'Archive');
  const deleteBtn = habit && h('button', { type: 'button', class: 'btn btn-danger-quiet delete-btn', onClick: () => remove() }, 'Delete habit');

  const el = h('form', { class: 'entry-form habit-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    kind === 'auto' && h('div', { class: 'habit-type-note' }, h('p', { class: 'type-title' }, TEMPLATE_INFO[template].title), h('p', { class: 'muted' }, TEMPLATE_INFO[template].description)),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.name }, 'Name'), nameInput),
    h('div', { class: 'field' }, h('p', { id: ids.icon, class: 'field-label' }, 'Icon'), iconGroup),
    kind === 'manual' && [h('div', { class: 'field' }, h('p', { id: ids.sched, class: 'field-label' }, 'How often'), schedGroup), daysField, timesField],
    fields.includes('amount') && h('div', { class: 'field' },
      h('label', { class: 'field-label', for: ids.amt }, amountLabel),
      h('div', { class: 'input-affix' }, sym, amountInput), echo,
      h('p', { id: ids.cur, class: 'visually-hidden' }, 'Currency'), curGroup),
    (fields.includes('category') || needCat) && h('div', { class: 'field' },
      h('label', { class: 'field-label', for: ids.cat }, 'Category', !needCat && h('span', { class: 'optional' }, ' (optional)')), catSelect),
    needCat && h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.max }, 'At most this many times a week'), maxInput),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.date }, 'Start date'), dateInput,
      h('p', { class: 'field-help' }, 'Days before this don’t count for or against you.')),
    h('div', { class: ['form-foot', habit && 'has-delete'] }, errBox, h('div', { class: 'foot-actions' }, deleteBtn, archiveBtn, saveBtn)));

  const fieldEl = { name: nameInput, icon: iconGroup, startDate: dateInput, days: dayBtns[0], times: timesGroup, amount: amountInput, currency: curGroup, category: catSelect, maxCount: maxInput };
  function clearError() {
    errBox.classList.remove('is-shown'); errText.textContent = '';
    for (const x of Object.values(fieldEl)) x?.removeAttribute?.('aria-invalid');
  }
  function showError(message, field) {
    clearError();
    errBox.replaceChildren(icon('alert', { size: 18 }), errText);
    errText.textContent = message;
    errBox.classList.add('is-shown');
    const x = fieldEl[field];
    if (!x) return;
    x.setAttribute('aria-invalid', 'true');
    if (x.focusChoice) x.focusChoice(); else x.focus();
  }

  async function save() {
    if (saving) return;
    let rec;
    try {
      rec = habitFromForm({
        kind, template, name: nameInput.value, icon: st.icon, startDate: dateInput.value,
        scheduleType: st.scheduleType, days: [...st.days], times: st.times,
        amountText: amountInput.value, currency: st.currency, categoryId: catSelect.value, maxCountText: maxInput.value,
      }, store.state, today, habit?.id ?? null);
    } catch (e) { showError(e.message, e.field); return; }
    saving = true;
    try {
      if (habit) await store.updateHabit(habit.id, rec); else await store.addHabit(rec);
    } catch (e) {
      saving = false;
      showError(ERRORS[e?.message] ?? 'Couldn’t save the habit. Try again.', e?.message === 'DuplicateHabit' ? 'name' : null);
      return;
    }
    close();
    toast(habit ? `Saved ${rec.name}` : `Added ${rec.name}`);
  }

  async function archive() {
    if (saving) return;
    saving = true;
    const to = !habit.archived;
    close();
    try { await store.updateHabit(habit.id, { archived: to }); } catch { toast('Couldn’t change the habit. Try again.'); return; }
    toast(to ? `Archived ${habit.name}. It’s hidden from Home and the list.` : `Unarchived ${habit.name}`, {
      returnTo: opener,
      action: { label: 'Undo', onClick: () => store.updateHabit(habit.id, { archived: !to }).catch(() => toast('Couldn’t undo that.')) },
    });
  }

  async function remove() {
    if (saving) return;
    saving = true;
    close();
    try { await store.deleteHabit(habit.id); } catch { toast('Couldn’t delete the habit. It may already be gone.'); return; }
    toast(`Deleted ${habit.name}`, {
      returnTo: opener,
      action: {
        label: 'Undo',
        onClick: () => store.restoreHabit(habit.id).then(() => toast(`Restored ${habit.name}`))
          .catch((e) => toast(e?.message === 'DuplicateHabit' ? 'Couldn’t restore: another habit now has that name.' : 'Couldn’t restore the habit.')),
      },
    });
  }

  paintSchedule();
  if (p.amount) echo.update();
  return el;
}
