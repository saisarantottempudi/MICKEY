// Export a backup and the backup reminder (Home banner). Decisions live in js/backup.js.
// iOS home-screen apps ignore <a download>, so the share sheet is used when it can take the file
// ("Save to Files" is one of its options); everywhere else the file downloads.
import { h, icon, toast } from './dom.js';
import {
  exportMethod, exportFileName, backupNudge, snoozeUntil,
  DEVICE_KEYS, readDeviceLocal, writeDeviceLocal,
} from '../backup.js';
import { hasRealData } from '../settings-logic.js';

export const EXPORT_HINT = 'On iPhone, choose Save to Files.';

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/**
 * Run from a click (the share sheet needs the user gesture). Resolves true once the file was shared or
 * the download was started (and only then records lastExportAt), false when cancelled or failed.
 */
export async function runExport(store, todayIso) {
  const name = exportFileName(todayIso);
  let blob;
  try { blob = new Blob([store.exportJson()], { type: 'application/json' }); } catch (e) {
    console.warn('export failed', e);
    toast('Couldn’t create the backup. Try again.');
    return false;
  }
  let file = null;
  try { file = new File([blob], name, { type: 'application/json' }); } catch { /* old browser: download */ }
  try {
    if (exportMethod(navigator, file) === 'share') {
      try {
        await navigator.share({ files: [file], title: name });
      } catch (e) {
        if (e?.name === 'AbortError') return false; // closed the share sheet: nothing to say
        download(blob, name); // share refused (e.g. gesture expired): fall back to a download
      }
    } else {
      download(blob, name);
    }
  } catch (e) {
    console.warn('export failed', e);
    toast('Couldn’t create the backup. Try again.');
    return false;
  }
  writeDeviceLocal(DEVICE_KEYS.lastExportAt, new Date().toISOString());
  toast(`Backup ready: ${name}`);
  return true;
}

/** The reminder for this device right now, or null. */
export function currentNudge(store, sync) {
  return backupNudge({
    now: Date.now(),
    lastExportAt: readDeviceLocal(DEVICE_KEYS.lastExportAt),
    snoozedUntil: readDeviceLocal(DEVICE_KEYS.snoozedUntil),
    hasRealData: hasRealData(store.state),
    syncActive: !!sync?.signedIn?.(),
  });
}

/** Calm, dismissible Home banner. Dismiss snoozes it for 7 days on this device. */
export function backupBanner({ store, sync, today }) {
  const n = currentNudge(store, sync);
  if (!n) return null;
  const el = h('div', { class: ['banner', 'backup-banner', `is-${n.severity}`], role: 'status' },
    h('span', { class: 'backup-banner-ico', 'aria-hidden': 'true' }, icon('shield', { size: 20 })),
    h('p', null, n.message),
    h('button', {
      type: 'button', class: 'btn backup-banner-btn',
      onClick: async () => {
        if (!(await runExport(store, today))) return;
        el.remove(); // focus was on the removed button: move it to the screen
        document.getElementById('main')?.focus({ preventScroll: true });
      },
    }, 'Back up now'),
    h('button', {
      type: 'button', class: 'icon-btn', 'aria-label': 'Remind me in a week',
      onClick: () => {
        writeDeviceLocal(DEVICE_KEYS.snoozedUntil, snoozeUntil(Date.now()));
        const main = document.getElementById('main');
        el.remove();
        main?.focus({ preventScroll: true });
      },
    }, icon('close', { size: 20 })));
  return el;
}
