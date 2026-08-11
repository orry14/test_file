import type { ApiDevSnapshot, ApiTeamSnapshot } from '@services/api';
import { belayStatus } from '@ropeteam/core';

/**
 * Single seam between the Ropeteam UI and "who needs help right now". The
 * derivations themselves (belayStatus, isResolvedBlocker, closurePct) live in
 * @ropeteam/core, shared with the desktop app so the two read the same real
 * signals the same way. This path stays so page imports don't churn.
 */
export { belayStatus, isResolvedBlocker, closurePct } from '@ropeteam/core';

export interface BelayAlert {
  dev: ApiDevSnapshot;
  /** The self-reported blocker check-in, if they filed one. */
  blocker?: ApiDevSnapshot['checkins'][number];
  /** A teammate whose own signals nominate them as this person's anchor. */
  anchor?: { helper: ApiDevSnapshot; reason: string };
}

/**
 * Anyone flagged by `belayStatus`, paired with a suggested anchor if another
 * teammate's `signals.anchorForBlocker` points at them ("this person already
 * solved something similar"). Never auto-resolves anything; purely a surface.
 */
export function belayAlerts(snapshot: ApiTeamSnapshot): BelayAlert[] {
  const all = Object.values(snapshot.team);
  const out: BelayAlert[] = [];
  for (const dev of all) {
    const { blocked, blocker } = belayStatus(dev);
    if (blocked) {
      let anchor: BelayAlert['anchor'];
      for (const o of all) {
        if (o.signals?.anchorForBlocker?.devId === dev.id) {
          anchor = { helper: o, reason: o.signals.anchorForBlocker.reason };
          break;
        }
      }
      out.push({ dev, blocker, anchor });
    }
  }
  return out;
}
