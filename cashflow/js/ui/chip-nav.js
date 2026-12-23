// Pure keyboard-navigation helpers for chip groups (radio chips where some may be hidden).

/**
 * Index to move to from `from` by `step` (+1/-1, or 'first'/'last'), skipping hidden chips and
 * wrapping around. visible: boolean[]. Returns -1 when nothing is visible.
 */
export function nextVisibleIndex(from, step, visible) {
  const n = visible.length;
  const shown = visible.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  if (!shown.length) return -1;
  if (step === 'first') return shown[0];
  if (step === 'last') return shown[shown.length - 1];
  let i = from < 0 ? (step > 0 ? -1 : 0) : from;
  for (let k = 0; k < n; k++) {
    i = (i + step + n) % n;
    if (visible[i]) return i;
  }
  return -1;
}

/** The one chip that takes Tab focus: the chosen one if visible, else the first visible, else -1. */
export function tabbableIndex(chosen, visible) {
  if (chosen >= 0 && visible[chosen]) return chosen;
  return visible.indexOf(true);
}
