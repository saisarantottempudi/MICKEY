// Open sheets, topmost last. Pure (no DOM) so the Escape behaviour is unit-tested; dom.js wires one
// document-level keydown listener to onKeydown, so Escape closes the top sheet wherever focus is.
export function createSheetStack() {
  const closers = [];
  return {
    push(close) { closers.push(close); },
    remove(close) { const i = closers.lastIndexOf(close); if (i >= 0) closers.splice(i, 1); },
    size: () => closers.length,
    /**
     * Returns true if it closed a sheet. Events already handled (defaultPrevented) are left alone, and so
     * is Escape while an IME is composing (keyCode 229 covers Safari, which reports isComposing late).
     */
    onKeydown(e) {
      if (e.key !== 'Escape' || e.defaultPrevented || !closers.length) return false;
      if (e.isComposing || e.keyCode === 229) return false;
      e.preventDefault();
      closers[closers.length - 1]();
      return true;
    },
  };
}
