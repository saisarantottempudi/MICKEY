// Backup safety: eviction protection (navigator.storage.persist), the backup reminder, and how an
// export reaches the user (share sheet on iOS, download elsewhere). Pure decisions + tiny device-local
// helpers. Everything here lives in localStorage on this device only: never exported, never synced.

export const DEVICE_KEYS = Object.freeze({
  persisted: 'cashflow.persisted', // 'true' | 'false': last navigator.storage.persist() answer
  lastExportAt: 'cashflow.lastExportAt', // ISO timestamp of the last export that reached the user
  snoozedUntil: 'cashflow.backupSnoozedUntil', // ISO timestamp: reminder hidden until then
});

export const BACKUP_MAX_AGE_DAYS = 30;
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;

/** Why a chosen file can't be imported, judged before it is read; null when it can. */
export function importFileProblem({ name, size }) {
  if (!/\.json$/i.test(name ?? '')) return 'Choose a MICKEY backup: a .json file.';
  if (!(size <= IMPORT_MAX_BYTES)) return 'That file is too big to be a MICKEY backup (20 MB at most).';
  return null;
}
export const SNOOZE_DAYS = 7;
const DAY = 86400000;

const defaultLs = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };

export function readDeviceLocal(key, ls = defaultLs()) {
  try { return ls?.getItem(key) ?? null; } catch { return null; }
}
export function writeDeviceLocal(key, value, ls = defaultLs()) {
  try { ls.setItem(key, String(value)); return true; } catch { return false; }
}
export function removeDeviceLocal(key, ls = defaultLs()) {
  try { ls?.removeItem(key); } catch { /* blocked: fine */ }
}

const ms = (s) => { const t = typeof s === 'string' ? Date.parse(s) : NaN; return Number.isFinite(t) ? t : null; };

/**
 * The reminder to show, or null. Shown when there is real (non-demo) data, sync is not active
 * (signed in and confirmed) and either nothing was ever exported from this device or the last
 * export is more than 30 days old. A snooze hides it until snoozedUntil.
 */
export function backupNudge({ now, lastExportAt, hasRealData, syncActive, snoozedUntil } = {}) {
  if (!hasRealData || syncActive) return null;
  // Timestamps from a wrong clock: an export more than a day ahead is unreadable (never exported);
  // a snooze longer than a fresh one (plus a day) is ignored.
  const snooze = ms(snoozedUntil);
  if (snooze != null && snooze > now && snooze <= now + (SNOOZE_DAYS + 1) * DAY) return null;
  let last = ms(lastExportAt);
  if (last != null && last > now + DAY) last = null;
  if (last == null) {
    return { severity: 'info', message: 'You haven’t backed up yet. Everything lives only in this browser, so export a copy you can keep.' };
  }
  const days = Math.floor((now - last) / DAY);
  if (days <= BACKUP_MAX_AGE_DAYS) return null;
  return { severity: 'warning', message: `Your last backup was ${days} days ago. Export a fresh copy to keep your recent changes safe.` };
}

export const snoozeUntil = (now) => new Date(now + SNOOZE_DAYS * DAY).toISOString();

export const exportFileName = (todayIso) => `cashflow-export-${todayIso}.json`;

/** 'share' when the browser can share this file (iOS home-screen apps), else 'download'. */
export function exportMethod(nav, file) {
  if (!file || typeof nav?.share !== 'function' || typeof nav?.canShare !== 'function') return 'download';
  try { return nav.canShare({ files: [file] }) ? 'share' : 'download'; } catch { return 'download'; }
}

/**
 * Ask the browser not to evict this site's storage. Feature-detected; never throws. Returns
 * true/false (and remembers it device-locally for Settings), or null when unsupported or failed.
 */
export async function requestPersist({ nav = globalThis.navigator, ls = defaultLs() } = {}) {
  const st = nav?.storage;
  if (typeof st?.persist !== 'function') return null;
  let result;
  try {
    result = typeof st.persisted === 'function' && await st.persisted() ? true : !!(await st.persist());
  } catch { return null; }
  writeDeviceLocal(DEVICE_KEYS.persisted, result, ls);
  return result;
}

export function storageStatus(flag) {
  return flag === 'true'
    ? { protected: true, text: 'Storage protected' }
    : { protected: false, text: 'Browser may clear this data if unused — install to Home Screen or turn on sync' };
}
