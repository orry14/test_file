// Light / dark handling, same contract as the web app's services/theme.ts so
// the two behave identically: dark is the native look, a `[data-theme]`
// attribute on <html> flips the token overrides in index.css, the choice is
// persisted, and a first run follows the OS setting.

const STORAGE_KEY = 'ropeteam-theme';

const stored = () => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
};

const systemPref = () =>
  window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';

export const resolveInitialTheme = () => stored() || systemPref();

let current = 'dark';
const listeners = new Set<(theme: string) => void>();

const apply = (theme: string) => {
  current = theme;
  document.documentElement.setAttribute('data-theme', theme);
  listeners.forEach((l) => l(theme));
};

export const getTheme = () => current;

export const subscribeTheme = (cb: (theme: string) => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** Apply without persisting — call once at boot, before render, so there's no flash. */
export const initTheme = () => apply(resolveInitialTheme());

/** Apply + persist — what the toggle calls. */
export const setTheme = (theme: string) => {
  apply(theme);
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* private mode — the attribute still flips, it just won't survive a restart */
  }
};
