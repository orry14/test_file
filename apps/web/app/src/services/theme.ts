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

/**
 * A theme token as a live CSS value. The browser resolves it at paint, so a
 * colour built this way follows the theme with no re-render — which is why the
 * toggle no longer reloads the page. Resolving it in JS (getComputedStyle at
 * module scope) is what froze every chart to the theme that was active at import.
 */
export const cssVar = (name: string, fallback: string): string => `var(${name}, ${fallback})`;

/**
 * The same colour at a lower opacity. A plain hex keeps the exact rgba() it
 * always produced; anything else — a var(), a color-mix — goes through
 * color-mix, because a `${color}59` hex-alpha suffix cannot express it.
 */
export const withAlpha = (color: string, alpha: number): string => {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    const n = parseInt(color.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  return `color-mix(in oklab, ${color} ${Math.round(alpha * 100)}%, transparent)`;
};

/** Flatten a token to a concrete colour — for canvas, which cannot read var(). */
export const resolveColor = (color: string): string => {
  const m = /^var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]+))?\)$/.exec(color.trim());
  if (!m || typeof document === 'undefined') return color;
  return getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || m[2]?.trim() || color;
};
