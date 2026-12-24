// "Erase this device": the local data plus every device-local leftover (sync session, theme mirror, last
// account, backup reminders, the PIN). Shared by Settings > Data and the lock screen's Forgot PIN.
import { eraseThisDevice } from '../sync.js';
import { DEVICE_KEYS, removeDeviceLocal } from '../backup.js';
import { createPinVault } from '../pin.js';
import { LAST_KEY } from './entry-sheet-parts.js';
import { THEME_KEY } from './theme.js';

/** Throws (and keeps the PIN) if the data couldn't be erased. The cloud copy is untouched. */
export async function eraseDevice(store, sync = null) {
  await eraseThisDevice(store, sync);
  for (const k of [LAST_KEY, THEME_KEY, DEVICE_KEYS.lastExportAt, DEVICE_KEYS.snoozedUntil]) removeDeviceLocal(k);
  createPinVault().clear();
}
