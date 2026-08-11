// Team-wall ordering, shared by the desktop Team tab and the web wall. The
// ranking sorts used to pull active people to the front, which made the order
// contradict its own label (someone on 134M above someone on 2.23B) and
// reshuffled the wall every time a live sitting aged out at ten minutes. Who
// is working now is already the dot, the green card, and the status filter.

export interface SortableMember {
  name?: string | null;
  lastActivity?: string | null;
  updatedAt?: string | null;
  windows?: { today?: { cost?: number; tokens?: number } | null } | null;
}

export type MemberSortKey = 'tokens' | 'spend' | 'name' | 'recent';

export function sortMembers<T extends SortableMember>(members: readonly T[], key: string): T[] {
  const byName = (a: T, b: T) => (a.name || '').localeCompare(b.name || '');
  const recentOf = (d: T) => d.updatedAt || d.lastActivity || '';
  if (key === 'name') return [...members].sort(byName);
  if (key === 'recent') return [...members].sort((a, b) => recentOf(b).localeCompare(recentOf(a)));
  if (key === 'spend') {
    return [...members].sort(
      (a, b) => (b.windows?.today?.cost || 0) - (a.windows?.today?.cost || 0) || byName(a, b),
    );
  }
  // 'tokens' (the web's 'busiest') — most tokens today, nothing else.
  return [...members].sort(
    (a, b) => (b.windows?.today?.tokens || 0) - (a.windows?.today?.tokens || 0) || byName(a, b),
  );
}
