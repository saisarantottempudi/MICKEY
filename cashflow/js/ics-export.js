// Hands a calendar file (text from js/ics.js) to the user: a download, or the share sheet where the browser
// can share files, because iOS home-screen apps ignore <a download> (as for backups, js/ui/backup-export.js).
import { exportMethod } from './backup.js';

export const ICS_NAME = 'MICKEY To-dos.ics';
const TYPE = 'text/calendar';

function download(blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.setAttribute('href', url);
  a.setAttribute('download', ICS_NAME);
  a.setAttribute('hidden', '');
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000); // Safari reads it a little later
}

/** Call from a click. Resolves 'shared', 'downloaded' or 'cancelled' (share sheet closed); throws if neither works. */
export async function saveIcs(text, { nav = globalThis.navigator } = {}) {
  const blob = new Blob([text], { type: `${TYPE};charset=utf-8` });
  let file = null;
  try { file = new File([blob], ICS_NAME, { type: TYPE }); } catch { /* old browser: download */ }
  if (exportMethod(nav, file) === 'share') {
    try { await nav.share({ files: [file] }); return 'shared'; } catch (e) {
      if (e?.name === 'AbortError') return 'cancelled';
    }
  }
  download(blob);
  return 'downloaded';
}
