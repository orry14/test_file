import { useEffect, useState } from 'react';
import { fmtUSD } from './aggregate';

// Money is off by default and lives behind one setting. Effort is measured in
// tokens; a dollar figure is an opt-in extra, never the headline.

let show = false;
const subs = new Set<(v: boolean) => void>();

export function primeShowCost(v: unknown) {
  const next = v === true;
  if (next === show) return;
  show = next;
  subs.forEach((f) => f(show));
}

export function showCostNow() {
  return show;
}

export function useShowCost() {
  const [v, setV] = useState(show);
  useEffect(() => {
    subs.add(setV);
    setV(show);
    return () => { subs.delete(setV); };
  }, []);
  return v;
}

/** A dollar figure, or null when the setting is off — render nothing on null. */
export function money(n?: number | null) {
  return show ? fmtUSD(n) : null;
}
