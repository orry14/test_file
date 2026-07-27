// Light / dark theme handling. The default is dark (the product's native look);
// a `[data-theme="light"]` attribute on <html> flips the token overrides in
// index.css. Choice is persisted; first-time visitors follow their OS setting.

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'lead-theme';

const stored = (): Theme | null => {
  const v = localStorage.getItem(STORAGE_KEY);
  return v === 'light' || v === 'dark' ? v : null;
};

const systemPref = (): Theme =>
  window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';

/** Stored choice if any, else the OS preference. */
export const resolveInitialTheme = (): Theme => stored() ?? systemPref();

let current: Theme = 'dark';
const listeners = new Set<(t: Theme) => void>();

const apply = (theme: Theme) => {
  current = theme;
  document.documentElement.setAttribute('data-theme', theme);
  listeners.forEach((l) => l(theme));
};

/** The active theme (kept in sync with the DOM attribute). */
export const getTheme = (): Theme => current;

/** Subscribe to theme changes; returns an unsubscribe fn. Used by useTheme. */
export const subscribeTheme = (cb: (t: Theme) => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** Apply without persisting — call once at boot (before render) to avoid a flash. */
export const initTheme = (): void => apply(resolveInitialTheme());

/** Apply + persist — call from the toggle. */
export const setTheme = (theme: Theme): void => {
  apply(theme);
  localStorage.setItem(STORAGE_KEY, theme);
};
