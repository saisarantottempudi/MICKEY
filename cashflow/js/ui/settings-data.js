// Settings > Data: export / import a JSON backup, demo data, and erase everything (behind a typed
// confirmation). Validation is pure (backupSummary in settings-logic.js); the store does the writing.
import { h, icon, openSheet, toast } from './dom.js';
import { backupSummary, hasRealData, deviceContents, hiddenGoneMessage, orphanMessage, countsText as counts } from '../settings-logic.js';
import { uid } from './entry-sheet-parts.js';
import { importBlockedMessage } from '../sync.js';
import { eraseDevice } from './erase-device.js';
import { eraseIntro } from './settings-vm.js';
import { createPinVault } from '../pin.js';
import { runExport, currentNudge, EXPORT_HINT } from './backup-export.js';
import { DEVICE_KEYS, readDeviceLocal, storageStatus, importFileProblem } from '../backup.js';

const ERASE_WORD = 'ERASE';
let importError = ''; // shown under Import until the next attempt; survives re-renders

function row({ ic, title, value, hint, onClick, danger, popup = true, id }) {
  return h('button', { type: 'button', id, class: ['set-row', danger && 'is-danger'], 'aria-haspopup': popup ? 'dialog' : null, onClick },
    h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon(ic, { size: 20 })),
    h('span', { class: 'set-text' }, h('span', { class: 'set-title' }, title), value && h('span', { class: 'set-value' }, value),
      hint && h('span', { class: 'set-hint' }, hint)),
    popup && h('span', { class: 'set-chev', 'aria-hidden': 'true' }, icon('chevron', { size: 18 })));
}

export function dataSection({ store, today, sync = null }) {
  const st = store.state;
  const hasDemo = [st.accounts, st.entries, st.rules, st.goals, st.habits, st.spaces, st.boards, st.tasks].some((xs) => xs.some((r) => r.isDemo));
  const { empty, hidden } = deviceContents(st);
  const errEl = h('p', { id: 'import-error', class: ['form-error', 'set-error', importError && 'is-shown'], role: 'alert' },
    importError && icon('alert', { size: 18 }), importError && h('span', null, importError));
  const file = h('input', {
    type: 'file', accept: 'application/json,.json', class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true',
    onChange: () => { const f = file.files?.[0]; file.value = ''; if (f) readBackup(store, f, sync); },
  });
  const storage = storageStatus(readDeviceLocal(DEVICE_KEYS.persisted));
  const nudge = currentNudge(store, sync);
  // After a backup: drop the reminder row and, if focus was in it, move focus to the Export row.
  const exported = () => {
    const nudgeRow = document.getElementById('backup-nudge-row');
    const hadFocus = nudgeRow?.contains(document.activeElement);
    nudgeRow?.remove();
    if (hadFocus) document.getElementById('export-row')?.focus();
  };
  return [
    h('div', { class: ['set-row', 'is-disabled', 'set-status', storage.protected ? 'is-ok' : 'is-warn'], role: 'group', 'aria-label': 'Storage on this device' },
      h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon(storage.protected ? 'shield' : 'info', { size: 20 })),
      h('span', { class: 'set-text' }, h('span', { class: 'set-title' }, 'Storage on this device'),
        h('span', { class: ['set-value', !storage.protected && 'warning'] }, storage.text))),
    // Said here and not under Sync: it holds with sync off too, and no To-dos screen can show them.
    hidden > 0 && h('div', { class: ['set-row', 'is-disabled'], role: 'group', 'aria-label': 'Hidden to-dos' },
      h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon('info', { size: 20 })),
      h('span', { class: 'set-text' }, h('span', { class: 'set-title' }, 'Hidden to-dos'), h('span', { class: 'set-value' }, orphanMessage(hidden)))),
    nudge && h('div', { id: 'backup-nudge-row', class: ['set-row', 'is-disabled', 'set-nudge'], role: 'status' },
      h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon('alert', { size: 20 })),
      h('span', { class: 'set-text' }, h('span', { class: 'set-title' }, 'Back up your data'), h('span', { class: 'set-value' }, nudge.message),
        h('button', { type: 'button', class: 'btn btn-primary set-nudge-btn', onClick: async () => { if (await runExport(store, today)) exported(); } }, 'Back up now'))),
    row({
      ic: 'down', id: 'export-row', title: 'Export a backup', value: 'Saves everything as a JSON file you can import later.', hint: EXPORT_HINT, popup: false,
      onClick: async () => { if (await runExport(store, today)) exported(); },
    }),
    row({
      ic: 'arrow', title: 'Import a backup', id: 'import-row', value: 'Replaces what’s on this device with a MICKEY backup file.', popup: false,
      onClick: () => {
        const blocked = importBlockedMessage(sync);
        if (blocked) { setImportError(blocked); return; }
        setImportError('');
        file.click();
      },
    }),
    file,
    errEl,
    hasDemo
      ? row({ ic: 'close', title: 'Clear demo data', value: 'Removes only the demo records. Your own data stays.', popup: false, onClick: () => clearDemo(store) })
      : row({ ic: 'wallet', title: 'Load demo data', value: 'Adds fake demo accounts, entries, habits and to-dos to try things out. Clear them any time.', popup: false, onClick: () => loadDemo(store) }),
    row({
      ic: 'trash', title: 'Erase all data on this device', danger: true,
      value: empty ? 'Nothing stored yet.' : 'Deletes every account, entry, goal, habit, to-do and setting here.',
      onClick: () => openEraseSheet(store, sync),
    }),
  ];
}

function setImportError(msg) {
  importError = msg;
  const el = document.getElementById('import-error');
  if (!el) return;
  el.classList.toggle('is-shown', !!msg);
  el.replaceChildren(...(msg ? [icon('alert', { size: 18 }), h('span', null, msg)] : []));
}

async function readBackup(store, f, sync) {
  let text; let summary;
  const reject = (message) => { setImportError(message); document.getElementById('import-row')?.focus(); };
  const problem = importFileProblem(f);
  if (problem) { reject(problem); return; }
  try { text = await f.text(); } catch { reject('Couldn’t read that file. Choose a MICKEY backup (.json).'); return; }
  try { summary = backupSummary(text); } catch (e) { reject(e.message); return; } // specific, user-readable problems
  setImportError('');
  const now = deviceContents(store.state);
  const { empty } = now;
  const what = counts(now.counts, '');
  let close = () => {};
  const when = summary.exportedAt ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(summary.exportedAt)) : null;
  const content = h('div', { class: 'confirm' },
    h('p', null, `${f.name}${when ? `, exported ${when}` : ''}, has ${counts(summary)}.`),
    empty
      ? h('p', { class: 'muted' }, 'This device has no data yet, so nothing is lost.')
      : h('p', null, h('strong', null, `Everything on this device will be replaced${what && `: ${what}`}.`), what && ' Export a backup first if you might want it back.'),
    now.hidden > 0 && h('p', null, hiddenGoneMessage(now.hidden)),
    h('div', { class: 'confirm-actions' },
      h('button', { type: 'button', class: 'btn', autofocus: true, onClick: () => close() }, 'Cancel'),
      h('button', {
        type: 'button', class: ['btn', empty ? 'btn-primary' : 'btn-danger'],
        onClick: async () => {
          close();
          const blocked = importBlockedMessage(sync); // signed in while the sheet was open
          if (blocked) { setImportError(blocked); return; }
          try { await store.importJson(text); toast(`Backup imported: ${counts(summary)}`); } catch {
            setImportError('Couldn’t import that backup. Your data is unchanged.');
          }
        },
      }, empty ? 'Import backup' : 'Replace my data')));
  close = openSheet(content, { title: 'Import this backup?' });
}

function loadDemo(store) {
  if (!hasRealData(store.state)) return addDemo(store);
  let close = () => {};
  const content = h('div', { class: 'confirm' },
    h('p', null, 'This adds fake demo records alongside your real data. You can remove them later with Clear demo data.'),
    h('div', { class: 'confirm-actions' },
      h('button', { type: 'button', class: 'btn', autofocus: true, onClick: () => close() }, 'Cancel'),
      h('button', { type: 'button', class: 'btn btn-primary', onClick: () => { close(); addDemo(store); } }, 'Add demo data')));
  close = openSheet(content, { title: 'Add demo data to your own?' });
}

async function addDemo(store) {
  try { await store.loadDemo(); toast('Demo data loaded. Clear it from here or from Home.'); } catch { toast('Couldn’t load demo data. Try again.'); }
}

async function clearDemo(store) {
  try { await store.clearDemo(); toast('Demo data cleared'); } catch (e) {
    toast(e?.message === 'DemoInUse'
      ? 'Can’t clear demo data: some of your own records use demo accounts.'
      : 'Couldn’t clear demo data. Try again.');
  }
}

/** Typed confirmation: the Erase button only works once ERASE is typed exactly. */
export function openEraseSheet(store, sync = null) {
  const ids = { input: uid('erase-in'), help: uid('erase-help') };
  const input = h('input', {
    id: ids.input, class: 'input erase-input', type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false',
    'aria-describedby': ids.help, onInput: () => paint(),
  });
  const help = h('p', { id: ids.help, class: 'field-help', 'aria-live': 'polite' });
  const btn = h('button', { type: 'submit', class: 'btn btn-danger save-btn' }, icon('trash', { size: 18 }), 'Erase everything');
  const ready = () => input.value.trim() === ERASE_WORD;
  function paint() {
    btn.setAttribute('aria-disabled', String(!ready()));
    help.textContent = ready() ? 'Ready. This can’t be undone.' : `Type ${ERASE_WORD} in capitals to turn on the button.`;
  }
  let close = () => {};
  let busy = false;
  const here = deviceContents(store.state);
  const syncedHere = !!sync?.signedIn?.();
  const form = h('form', {
    class: 'entry-form erase-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      if (!ready()) { input.focus(); help.textContent = `Type ${ERASE_WORD} exactly to confirm.`; return; }
      if (busy) return;
      busy = true;
      // Local only: signs out of sync and forgets its session first; the cloud copy is untouched.
      try { await eraseDevice(store, sync); } catch { busy = false; help.textContent = 'Couldn’t erase. Nothing was deleted. Try again.'; return; }
      close();
      location.hash = '#/home';
      toast('Everything on this device has been erased');
    },
  },
  h('p', null, eraseIntro(counts(here.counts, 'every record'), createPinVault().hasPin())),
  here.hidden > 0 && h('p', null, hiddenGoneMessage(here.hidden)),
  syncedHere && h('p', null, h('strong', null, 'This removes the data from this device only. Your cloud copy stays and will come back if you sign in again.')),
  h('p', { class: 'muted' }, syncedHere ? 'You’ll be signed out of sync on this device. To delete the cloud copy too, use the Supabase dashboard.' : 'Export a backup first if you might want any of it back.'),
  h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.input }, `Type ${ERASE_WORD} to confirm`), input, help),
  h('div', { class: 'form-foot' }, h('div', { class: 'foot-actions' },
    h('button', { type: 'button', class: 'btn', onClick: () => close() }, 'Cancel'), btn)));
  paint();
  close = openSheet(form, { title: 'Erase all data?' });
  return close;
}
