// Theme application. The chosen theme is mirrored to localStorage so the inline script in index.html
// can set data-theme before first paint (no light flash for a dark choice). Device-local mirror only;
// the source of truth is the synced `theme` setting.
export const THEME_KEY = 'cashflow.theme';
// Must match --bg in css/tokens.css (light, dark).
const THEME_COLOR = { light: '#f5f2fb', dark: '#090d16' };

export function applyTheme(theme) {
  const el = document.documentElement;
  const chosen = theme === 'light' || theme === 'dark' ? theme : null;
  if (chosen) el.dataset.theme = chosen; else delete el.dataset.theme;
  try {
    if (chosen) localStorage.setItem(THEME_KEY, chosen); else localStorage.removeItem(THEME_KEY);
  } catch { /* storage blocked: the theme still applies after load */ }
  // Browser chrome colour: follow the explicit choice, or the system when 'system'.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const media = meta.dataset.media ?? meta.getAttribute('media');
    if (!meta.dataset.media && media) meta.dataset.media = media;
    if (chosen) { meta.removeAttribute('media'); meta.setAttribute('content', THEME_COLOR[chosen]); }
    else if (meta.dataset.media) {
      meta.setAttribute('media', meta.dataset.media);
      meta.setAttribute('content', meta.dataset.media.includes('dark') ? THEME_COLOR.dark : THEME_COLOR.light);
    }
  }
}
