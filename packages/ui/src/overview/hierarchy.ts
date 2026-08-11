import type { OverviewPerson } from './model.js';

/**
 * The one "who reports to whom" deriver, shared by both apps.
 *
 * Rule: managerId reporting lines are the primary tree — never inferred from
 * role or team. Where a scope has no reporting-line reports to show (no lines
 * set anywhere), the reports list falls back to grouping the visible people by
 * team membership, so it never renders empty while real people exist. The web
 * used to draw lines-only (blank until an admin set them); the desktop drew
 * its own roster-shaped tree. Same tree on both now, by construction.
 */

export interface ReportGroup {
  /** Team name in fallback mode; absent for a solid reporting-line group. */
  label?: string;
  people: OverviewPerson[];
}

export interface OverviewHierarchy {
  byId: Map<string, OverviewPerson>;
  /** Honest tops of the org: no visible manager AND someone reports to them. */
  rootIds: string[];
  /** No visible manager and no reports — position genuinely unknown. */
  unassigned: OverviewPerson[];
  /** True when there are no reporting lines at all and the tree is team-grouped. */
  fallback: boolean;
  /** Solid-line direct reports. */
  reportsOf(id: string): OverviewPerson[];
  /** What the Direct Reports section shows at a scope (null = top level). */
  reportGroupsAt(scopeId: string | null): ReportGroup[];
  /** Root → … → parent chain, walked over visible people only. */
  ancestorsOf(id: string): OverviewPerson[];
  /** Everyone at or below a scope (null = everyone visible). */
  membersAt(scopeId: string | null): OverviewPerson[];
  /** Subtree size below a person + how many of them need help. */
  summaryOf(id: string): { count: number; belay: number };
}

const NO_TEAM = 'No team';

export function buildOverviewHierarchy(people: OverviewPerson[]): OverviewHierarchy {
  const byId = new Map(people.map((p) => [p.id, p]));

  // A managerId pointing outside the visible set isn't an edge here — the
  // viewer's manager may be real but out of their scope, which is the edge of
  // what's synced, not a broken chain.
  const childrenOf = new Map<string, OverviewPerson[]>();
  for (const p of people) {
    if (!p.managerId || p.managerId === p.id || !byId.has(p.managerId)) continue;
    const list = childrenOf.get(p.managerId) ?? [];
    list.push(p);
    childrenOf.set(p.managerId, list);
  }

  const hasVisibleManager = (p: OverviewPerson): boolean =>
    Boolean(p.managerId && p.managerId !== p.id && byId.has(p.managerId));

  const rootIds = people
    .filter((p) => !hasVisibleManager(p) && (childrenOf.get(p.id)?.length ?? 0) > 0)
    .map((p) => p.id);
  const unassigned = people.filter(
    (p) => !hasVisibleManager(p) && (childrenOf.get(p.id)?.length ?? 0) === 0,
  );

  const fallback = rootIds.length === 0 && people.length > 0;

  const reportsOf = (id: string): OverviewPerson[] => childrenOf.get(id) ?? [];

  const subtreeIds = (id: string): Set<string> => {
    const ids = new Set<string>();
    const walk = (cur: string): void => {
      if (ids.has(cur)) return; // a cycle would otherwise spin here forever
      ids.add(cur);
      for (const child of childrenOf.get(cur) ?? []) walk(child.id);
    };
    walk(id);
    return ids;
  };

  const teamGroups = (): ReportGroup[] => {
    const byTeam = new Map<string, OverviewPerson[]>();
    for (const p of people) {
      const team = p.team && p.team !== NO_TEAM ? p.team : NO_TEAM;
      const list = byTeam.get(team) ?? [];
      list.push(p);
      byTeam.set(team, list);
    }
    return [...byTeam.entries()]
      .sort(([a], [b]) => (a === NO_TEAM ? 1 : b === NO_TEAM ? -1 : a.localeCompare(b)))
      .map(([label, members]) => ({
        label,
        people: [...members].sort((a, b) => a.name.localeCompare(b.name)),
      }));
  };

  const reportGroupsAt = (scopeId: string | null): ReportGroup[] => {
    if (scopeId) {
      const solid = reportsOf(scopeId);
      return solid.length ? [{ people: solid }] : [];
    }
    // Top level. One root — show that person's reports immediately, so landing
    // here shows real people rather than a single self-referential row. Several
    // roots — no one default to pick, so the roots are the entry points.
    if (rootIds.length === 1) return [{ people: reportsOf(rootIds[0]) }];
    if (rootIds.length > 1) {
      const roots = rootIds
        .map((id) => byId.get(id))
        .filter((p): p is OverviewPerson => Boolean(p));
      return [{ people: roots }];
    }
    return fallback ? teamGroups() : [];
  };

  const ancestorsOf = (id: string): OverviewPerson[] => {
    const self = byId.get(id);
    if (!self) return [];
    const chain: OverviewPerson[] = [];
    const seen = new Set<string>([id]);
    let cursor = self.managerId;
    while (cursor && !seen.has(cursor)) {
      const node = byId.get(cursor);
      if (!node) break;
      chain.unshift(node);
      seen.add(node.id);
      cursor = node.managerId;
    }
    return chain;
  };

  const membersAt = (scopeId: string | null): OverviewPerson[] => {
    if (!scopeId) return people;
    const ids = subtreeIds(scopeId);
    return people.filter((p) => ids.has(p.id));
  };

  const summaryOf = (id: string): { count: number; belay: number } => {
    const ids = subtreeIds(id);
    let count = 0;
    let belay = 0;
    for (const sub of ids) {
      if (sub === id) continue;
      count += 1;
      if (byId.get(sub)?.blocked) belay += 1;
    }
    return { count, belay };
  };

  return {
    byId,
    rootIds,
    unassigned,
    fallback,
    reportsOf,
    reportGroupsAt,
    ancestorsOf,
    membersAt,
    summaryOf,
  };
}
