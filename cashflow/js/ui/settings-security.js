// Settings > Security: set, change and remove the app PIN, the auto-lock choice, Lock now.
// Everything here is device-local (js/pin.js); nothing touches the store.
import { h, icon, openSheet, toast } from './dom.js';
import { uid, errorLine } from './entry-sheet-parts.js';
import { isPin, isTrivialPin, waitText, PIN_MIN, PIN_MAX } from '../pin.js';

const MODES = [
  ['hidden30', 'After 30 seconds in the background'], ['1', 'After 1 minute without use'], ['5', 'After 5 minutes without use'],
  ['15', 'After 15 minutes without use'], ['never', 'Only when Cashflow is opened'],
];

function row({ ic, title, value, popup = true, onClick }) {
  return h('button', { type: 'button', class: 'set-row', 'aria-haspopup': popup ? 'dialog' : null, onClick },
    h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon(ic, { size: 20 })),
    h('span', { class: 'set-text' }, h('span', { class: 'set-title' }, title), value && h('span', { class: 'set-value' }, value)),
    popup && h('span', { class: 'set-chev', 'aria-hidden': 'true' }, icon('chevron', { size: 18 })));
}

/**
 * While a lockout runs, call onWait(text) now and every second, then onWait(null) once when it is over.
 * Returns {check, stop}: check() after a try that may have started one.
 */
function watchLockout(vault, onWait) {
  let timer = null;
  let on = false;
  function check() {
    clearTimeout(timer);
    const ms = vault.remaining();
    if (ms > 0) { on = true; onWait(`Too many tries. Try again in ${waitText(ms)}.`); timer = setTimeout(check, Math.min(1000, ms)); }
    else if (on) { on = false; onWait(null); }
  }
  return { check, stop: () => clearTimeout(timer) };
}

export function securitySection({ lock }) {
  const { vault } = lock;
  const scope = h('p', { class: 'set-note' }, 'A PIN hides Cashflow from someone who picks up this device while it’s unlocked. It doesn’t encrypt your data, so it won’t stop someone who can use developer tools here. It applies to this device only and is never synced or backed up.');
  if (!vault.hasPin()) return [row({ ic: 'lock', title: 'Set a PIN', value: 'Off. Anyone using this device can open Cashflow.', onClick: () => openSet(lock) }), scope];
  const id = uid('autolock');
  const select = h('select', {
    id, class: 'input',
    onChange: () => { if (vault.setMode(select.value)) lock.changed(); else { select.value = vault.mode(); toast('Couldn’t save that change. Try again.'); } },
  }, MODES.map(([value, label]) => h('option', { value, selected: value === vault.mode() }, label)));
  const waiting = h('p', { class: 'set-note warning', hidden: true });
  const watch = watchLockout(vault, (text) => {
    waiting.hidden = !text;
    waiting.textContent = text ?? '';
    if (text) setTimeout(() => { if (!waiting.isConnected) watch.stop(); }, 0); // this render was replaced
  });
  watch.check();
  return [
    row({ ic: 'lock', title: 'Lock now', value: 'Locks every open Cashflow tab on this device.', popup: false, onClick: () => lock.lockNow() }),
    h('div', { class: 'set-choice' }, h('div', { class: 'set-text' }, h('label', { class: 'set-title', for: id }, 'Lock automatically'),
      h('span', { class: 'set-value' }, 'Cashflow also locks every time it’s opened or reloaded.')), select),
    row({ ic: 'edit', title: 'Change PIN', onClick: () => openChange(lock, watch.check) }),
    row({ ic: 'close', title: 'Remove PIN', onClick: () => openRemove(lock, watch.check) }),
    waiting,
    scope,
  ];
}

// A text field drawn as dots (.pin-input), so password managers don't offer to save the PIN. A browser
// that can't draw dots gets a real password field instead.
const canMask = () => globalThis.CSS?.supports?.('-webkit-text-security', 'disc') ?? false;

function pinField(label, props = {}) {
  const id = uid('pin');
  const input = h('input', {
    id, name: id, class: 'input pin-input', type: canMask() ? 'text' : 'password', inputmode: 'numeric', autocomplete: 'off',
    autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: String(PIN_MAX),
    'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '', ...props,
  });
  input.addEventListener('input', () => { const v = input.value.replace(/[^0-9]/g, ''); if (v !== input.value) input.value = v; });
  return { input, field: h('div', { class: 'field' }, h('label', { class: 'field-label', for: id }, label), input) };
}

const SAFER = 'Longer PINs are safer.';

/** Two fields for a new PIN; read() returns it, or shows what's wrong and returns null. */
function newPin(autofocus) {
  const hintId = uid('pin-hint');
  const a = pinField(`New PIN, ${PIN_MIN} to ${PIN_MAX} digits`, { autofocus, 'aria-describedby': hintId });
  const b = pinField('New PIN again');
  const hint = h('p', { id: hintId, class: 'field-help', role: 'status' }, SAFER);
  a.input.addEventListener('input', () => { hint.textContent = isPin(a.input.value) && isTrivialPin(a.input.value) ? 'That PIN is easy to guess. You can still use it.' : SAFER; });
  a.field.append(hint);
  return {
    fields: [a.field, b.field],
    read(err) {
      if (!isPin(a.input.value)) { err.show(`Enter ${PIN_MIN} to ${PIN_MAX} digits`, a.input); return null; }
      if (a.input.value !== b.input.value) { b.input.value = ''; err.show('The two PINs don’t match', b.input); return null; }
      return a.input.value;
    },
  };
}

/** What to say about a failed check of the current PIN. */
function problem(r) {
  if (r.reason === 'none') return 'The PIN was already removed in another tab. Close this and check Settings.';
  if (r.reason === 'error') return 'Couldn’t check the PIN. Try again.';
  return `Incorrect PIN, ${r.triesLeft} ${r.triesLeft === 1 ? 'try' : 'tries'} left`;
}

/** checks: the vault when the form asks for the current PIN: a lockout then turns the whole form off. */
function pinSheet({ title, intro, fields, action, danger = false, checks = null, onClose, run }) {
  const err = errorLine(uid('pin-err'));
  // The countdown changes every second, so it is not live; the start and end are announced separately.
  const waiting = h('p', { class: 'form-error' });
  const said = h('p', { class: 'visually-hidden', role: 'status' });
  const btn = h('button', { type: 'submit', class: ['btn', 'save-btn', danger ? 'btn-danger' : 'btn-primary'] }, action);
  let off = false;
  const watch = checks && watchLockout(checks, (text) => {
    waiting.classList.toggle('is-shown', !!text);
    waiting.textContent = text ?? '';
    if (off === !!text) return;
    off = !!text;
    err.clear();
    said.textContent = text ?? 'You can try again now.';
    const inputs = [...form.querySelectorAll('input')];
    for (const el of [...inputs, btn]) el.disabled = off;
    if (off) { if (document.contains(form)) form.focus({ preventScroll: true }); } else if (document.activeElement === form) inputs[0].focus();
  });
  let busy = false;
  const form = h('form', {
    class: 'entry-form pin-form', tabindex: '-1', novalidate: true, autocomplete: 'off', onInput: () => err.clear(),
    onSubmit: async (e) => {
      e.preventDefault();
      if (busy || off) return;
      busy = true;
      try { const done = await run(err); if (done) { close(); toast(done); } } catch (x) {
        err.show(x?.message === 'PinExists' ? 'A PIN was already set in another tab. Close this and check Settings.' : 'Couldn’t save the PIN on this device. Try again.');
      } finally { busy = false; watch?.check(); }
    },
  }, intro, fields, h('div', { class: 'form-foot' }, err.box, waiting, said, btn));
  const close = openSheet(form, { title, onClose: () => { watch?.stop(); onClose?.(); } });
  watch?.check();
}

function openSet(lock) {
  if (!globalThis.crypto?.subtle) { toast('A PIN needs a secure (https) address. Open Cashflow over https to set one.'); return; }
  const n = newPin(true);
  pinSheet({
    title: 'Set a PIN', action: 'Set PIN', fields: n.fields,
    intro: h('p', null, 'If you forget it, the only way back in is to erase Cashflow’s data on this device. Turn on sync or export a backup first.'),
    async run(err) {
      const pin = n.read(err);
      if (!pin) return null;
      await lock.vault.set(pin);
      lock.changed();
      return 'PIN set';
    },
  });
}

function openChange(lock, onClose) {
  const cur = pinField('Current PIN', { autofocus: true });
  const n = newPin(false);
  pinSheet({
    title: 'Change PIN', action: 'Change PIN', checks: lock.vault, onClose, fields: [cur.field, ...n.fields],
    async run(err) {
      if (!isPin(cur.input.value)) { err.show('Enter your current PIN', cur.input); return null; }
      const pin = n.read(err);
      if (!pin) return null;
      const r = await lock.vault.change(cur.input.value, pin);
      if (!r.ok) { cur.input.value = ''; err.show(problem(r), cur.input); return null; }
      return 'PIN changed';
    },
  });
}

function openRemove(lock, onClose) {
  const cur = pinField('Current PIN', { autofocus: true });
  pinSheet({
    title: 'Remove PIN', action: 'Remove PIN', checks: lock.vault, onClose, danger: true, fields: [cur.field],
    intro: h('p', null, 'Anyone using this device will be able to open Cashflow.'),
    async run(err) {
      if (!isPin(cur.input.value)) { err.show('Enter your current PIN', cur.input); return null; }
      const r = await lock.vault.remove(cur.input.value);
      if (!r.ok) { cur.input.value = ''; err.show(problem(r), cur.input); return null; }
      lock.changed();
      return 'PIN removed';
    },
  });
}
