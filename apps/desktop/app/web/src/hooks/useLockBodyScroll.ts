import { useEffect } from 'react';

/** Freeze the page behind an open overlay; restores the prior value on unmount. */
export function useLockBodyScroll(active = true): void {
  useEffect(() => {
    if (!active) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [active]);
}
