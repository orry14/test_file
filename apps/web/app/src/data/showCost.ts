import { useEffect, useState } from 'react';

// Dollars are opt-in. Effort is measured in tokens; cost is an extra a reader
// turns on for themselves, so it lives per-browser rather than on the account.

const KEY = 'rt.showCost';

const read = (): boolean => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};

let show = read();
const subs = new Set<(v: boolean) => void>();

export function setShowCost(v: boolean): void {
  show = v;
  try {
    localStorage.setItem(KEY, v ? '1' : '0');
  } catch {
    /* private mode — the session still honours the choice */
  }
  subs.forEach((f) => f(show));
}

export function showCostNow(): boolean {
  return show;
}

export function useShowCost(): boolean {
  const [v, setV] = useState(show);
  useEffect(() => {
    subs.add(setV);
    setV(show);
    return () => {
      subs.delete(setV);
    };
  }, []);
  return v;
}

/** The one currency formatter — every surface used to define its own. */
export const fmtUsd = (n: number): string =>
  `$${n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toFixed(2)}`;
