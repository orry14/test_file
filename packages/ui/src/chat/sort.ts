import type { ChatChannelRow, ChatPersonRow } from './types.js';

/**
 * The two-tier sidebar rule, stated precisely because the naive formula
 * breaks in an org where everyone codes all day: unread and recently-messaged
 * rows rank by lastMessageAt, ABOVE everything — a silent teammate's coding
 * never outranks yesterday's unread conversation. Work-recency (already
 * hour-quantized by the server, so rows cannot reshuffle within the hour)
 * orders only the remainder; whoever has neither sits alphabetical at the
 * bottom. Ties break on threadKey so the order is deterministic.
 */
type SortableRow = { threadKey: string; unread?: boolean; lastMessageAt?: string | null; lastWorkAt?: string | null; name?: string };

const tierOf = (r: SortableRow): number => {
  if (r.unread || r.lastMessageAt) return 0;
  if (r.lastWorkAt) return 1;
  return 2;
};

export function twoTierSort<T extends SortableRow>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const ta = tierOf(a);
    const tb = tierOf(b);
    if (ta !== tb) return ta - tb;
    if (ta === 0) {
      const am = a.lastMessageAt ?? '';
      const bm = b.lastMessageAt ?? '';
      if (am !== bm) return bm.localeCompare(am);
    }
    if (ta === 1) {
      const aw = a.lastWorkAt ?? '';
      const bw = b.lastWorkAt ?? '';
      if (aw !== bw) return bw.localeCompare(aw);
    }
    if (ta === 2) {
      const an = a.name ?? '';
      const bn = b.name ?? '';
      if (an !== bn) return an.localeCompare(bn);
    }
    return a.threadKey.localeCompare(b.threadKey);
  });
}

export type { ChatChannelRow as SortableChannelRow, ChatPersonRow as SortablePersonRow };
