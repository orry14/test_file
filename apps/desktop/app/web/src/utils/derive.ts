import type { TeamSnapshot, DevSnapshot, BelayAlert } from '@appTypes/models';

// Everything here is computed FROM the snapshot — proving the UI is wired to
// data, not hardcoded. Swap the snapshot source and these recompute unchanged.

export interface LiveMetrics {
  active: number;
  total: number;
  todayCost: number;
  weekCost: number;
}

export function liveMetrics(team: Record<string, DevSnapshot>): LiveMetrics {
  const d = Object.values(team);
  return {
    active: d.filter((x) => x.status === 'active').length,
    total: d.length,
    todayCost: d.reduce((a, x) => a + (x.windows?.today?.cost ?? 0), 0),
    weekCost: d.reduce((a, x) => a + (x.windows?.week?.cost ?? 0), 0),
  };
}

// Belay signal (§04): anyone with a blocker check-in OR a §08 divergence flag.
// For each, find a teammate whose twin flagged them as the anchor to reach out to.
export function belayAlerts(snapshot: TeamSnapshot): BelayAlert[] {
  const all = Object.values(snapshot.team);
  const out: BelayAlert[] = [];
  for (const dev of all) {
    const blocker = (dev.checkins ?? []).find((c) => c.type === 'blocker');
    if (dev.signals?.divergenceFlag || blocker) {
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
