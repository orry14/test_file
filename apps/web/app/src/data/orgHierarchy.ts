/**
 * Single seam between the org-hierarchy UI (dashboard drill-down, reporting
 * tree) and its data source. Nodes are a flat adjacency list (`parentId`),
 * so arbitrary depth/reorgs need no layout changes — see OrgTree for the
 * tidy-tree rendering. Sample org for now (~55 invented people,
 * matches the Overview bar graph's roster) while the live reporting graph
 * is wired — swapping this file for an API-backed source is the only change
 * needed to go live; every consumer only ever calls the functions below.
 */

export type Role = 'manager' | 'director' | 'lead' | 'engineer';
export type Status = 'active' | 'blocked' | 'slack';

export interface OrgNode {
  id: string;
  name: string;
  initials: string;
  /**
   * The member's photo. Set by orgSource from the roster; absent in the demo
   * fixture, where initials are the honest answer. Declared here because two
   * screens were rendering `initials` unconditionally and dropping a photo the
   * node already carried.
   */
  avatarUrl?: string;
  role: Role;
  /** Solid reporting line — who they report to (null for the top of the org). */
  parentId: string | null;
  status: Status;
  /** Home team — drives the node's border tint / colour grouping. */
  cluster: string;
  /**
   * Every team they contribute to (many-to-many; always includes `cluster`).
   * Membership is a tag, not a reporting edge — this is how one person sits on
   * more than one team without breaking the single-parent tree.
   */
  teams: string[];
  /**
   * Dotted-line (secondary) managers — genuine dual reporting, e.g. someone
   * whose solid line is a lead but who also answers to another manager for a
   * specific project.
   */
  dottedParentIds?: string[];
  /** Why they need help (blocked / rope-slack only). */
  reason?: string;
}

/* -------------------------------------------------- roster (matches Overview) */

const TEAM_KEYS = ['Growth', 'Infra', 'Data', 'Design', 'Platform', 'Mobile'] as const;
export type TeamKey = (typeof TEAM_KEYS)[number];
export { TEAM_KEYS };

/* Which director's division each team rolls up into. */
const DIVISION_OF: Record<TeamKey, string> = {
  Growth: 'd-prod',
  Data: 'd-prod',
  Design: 'd-prod',
  Infra: 'd-core',
  Platform: 'd-core',
  Mobile: 'd-core',
};

/* Teams each director oversees — so a team spotlight lights up their whole chain. */
const DIVISION_TEAMS: Record<string, TeamKey[]> = {
  'd-prod': ['Growth', 'Data', 'Design'],
  'd-core': ['Infra', 'Platform', 'Mobile'],
};

/* Multi-team membership (Case A) — a few people who *contribute* to a second team
 * but keep one manager. Rendered as extra cluster dots on the node, never as a
 * reporting edge. Keyed by node id → additional team(s) beyond their home team. */
const ALSO_ON: Record<string, TeamKey[]> = {
  f8: ['Platform'], // Ike J. (Data) also helps Platform
  f20: ['Growth'], // Uma G. (Data) also on Growth
  f13: ['Mobile'], // Ned C. (Infra) also on Mobile
  f2: ['Growth'], // Cara V. (Data lead) also drives a Growth initiative
};

/* Dotted-line / dual reporting (Case B) — genuine second manager. Keyed by node
 * id → the secondary lead id(s). Kept tiny on purpose. */
const DOTTED_TO: Record<string, string[]> = {
  f9: ['f4'], // Jo A. (Design) also dotted-reports to the Platform lead
  b0: ['f2'], // Maya P. (Growth) is on loan to the Data lead while blocked
};

/* The six who "need help" — identical to the Overview's blocked list
 * (name · team · reason). Kai is the rope-slack case; the rest are blocked. */
const BELAY: { name: string; team: TeamKey; status: Status; reason: string }[] = [
  { name: 'Maya P.', team: 'Growth', status: 'blocked', reason: 'deploy pipeline — 3 retries' },
  { name: 'Nia G.', team: 'Data', status: 'blocked', reason: 'circling on flaky test' },
  { name: 'Leo L.', team: 'Infra', status: 'blocked', reason: 'same auth error, reopened 4×' },
  { name: 'Tara S.', team: 'Design', status: 'blocked', reason: 'cost climbing, no closure' },
  { name: 'Bo M.', team: 'Data', status: 'blocked', reason: 'stuck on migration' },
  { name: 'Kai S.', team: 'Infra', status: 'slack', reason: 'no activity for 9 days' },
];

/* The Overview's 46 filler members, in order. Index % 6 gives their team (same
 * as the Overview), and the first member of each team is promoted to that team's
 * lead — so the full 52-person roster is mirrored, now with a hierarchy. */
const FILLER_NAMES = [
  'Ana R.', 'Ben T.', 'Cara V.', 'Dev N.', 'Eli K.', 'Fay O.', 'Gus P.', 'Hana W.',
  'Ike J.', 'Jo A.', 'Kim D.', 'Lars M.', 'Mira B.', 'Ned C.', 'Ozzy F.', 'Priya S.',
  'Quin L.', 'Rae H.', 'Sam E.', 'Tom Y.', 'Uma G.', 'Vik R.', 'Wes T.', 'Xan P.',
  'Yara N.', 'Zed K.', 'Ava C.', 'Bao L.', 'Cy M.', 'Dara O.', 'Emi T.', 'Finn R.',
  'Gia H.', 'Hugo B.', 'Ira D.', 'Jax W.', 'Kira P.', 'Lena F.', 'Milo S.', 'Nell A.',
  'Omar V.', 'Pax N.', 'Rhea G.', 'Soren K.', 'Tess R.', 'Uri M.',
];

const initialsOf = (name: string): string => {
  const parts = name.replace(/\./g, '').split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase();
};

/* Build the flat adjacency list — the single source of truth. Layout/rendering
 * is a UI concern (see OrgTree); nothing here encodes a position. Swapping this
 * for an API roster is the only change needed to go live. */
const buildRoster = (): OrgNode[] => {
  const nodes: OrgNode[] = [
    { id: 'm', name: 'Edo', initials: 'ED', role: 'manager', parentId: null, status: 'active', cluster: 'Org', teams: [...TEAM_KEYS] },
    { id: 'd-prod', name: 'Dana Okoye', initials: 'DO', role: 'director', parentId: 'm', status: 'active', cluster: 'Product', teams: DIVISION_TEAMS['d-prod'] },
    { id: 'd-core', name: 'Ravi Menon', initials: 'RM', role: 'director', parentId: 'm', status: 'active', cluster: 'Core', teams: DIVISION_TEAMS['d-core'] },
  ];

  // The first filler of each team (indices 0–5) is that team's lead.
  const leadIdOf: Partial<Record<TeamKey, string>> = {};
  FILLER_NAMES.forEach((_, i) => {
    if (i < TEAM_KEYS.length) leadIdOf[TEAM_KEYS[i]] = `f${i}`;
  });
  const teamOfLead = (leadId: string): TeamKey | undefined =>
    (Object.keys(leadIdOf) as TeamKey[]).find((t) => leadIdOf[t] === leadId);

  // Home team + any extra memberships + the team of any dotted-line manager.
  const teamsFor = (id: string, home: TeamKey): string[] => {
    const dottedTeams = (DOTTED_TO[id] ?? []).map(teamOfLead).filter(Boolean) as TeamKey[];
    return [...new Set<string>([home, ...(ALSO_ON[id] ?? []), ...dottedTeams])];
  };

  FILLER_NAMES.forEach((name, i) => {
    const team = TEAM_KEYS[i % TEAM_KEYS.length];
    const isLead = i < TEAM_KEYS.length;
    const id = `f${i}`;
    nodes.push({
      id,
      name,
      initials: initialsOf(name),
      role: isLead ? 'lead' : 'engineer',
      parentId: isLead ? DIVISION_OF[team] : (leadIdOf[team] as string),
      status: 'active',
      cluster: team,
      teams: teamsFor(id, team),
      dottedParentIds: DOTTED_TO[id],
    });
  });

  BELAY.forEach((b, i) => {
    const id = `b${i}`;
    nodes.push({
      id,
      name: b.name,
      initials: initialsOf(b.name),
      role: 'engineer',
      parentId: leadIdOf[b.team] as string,
      status: b.status,
      cluster: b.team,
      teams: teamsFor(id, b.team),
      dottedParentIds: DOTTED_TO[id],
      reason: b.reason,
    });
  });

  return nodes;
};

/* 55 nodes total = the Overview's 52 people (6 leads + 46 engineers) under a
 * 3-person management spine (Edo + 2 directors). */
export const NODES: OrgNode[] = buildRoster();

/* Top of the org — the default landing node when no one's drilled in yet. */
export const ROOT_ID = 'm';

/* --------------------------------------------------------------- indices */

const byId = new Map(NODES.map((n) => [n.id, n]));

const childrenOf = new Map<string, string[]>();
for (const n of NODES) {
  if (n.parentId) {
    const arr = childrenOf.get(n.parentId) ?? [];
    arr.push(n.id);
    childrenOf.set(n.parentId, arr);
  }
}

// Reverse of dottedParentIds — who dotted-reports *to* a given node.
const dottedChildrenOf = new Map<string, string[]>();
for (const n of NODES) {
  for (const pid of n.dottedParentIds ?? []) {
    const arr = dottedChildrenOf.get(pid) ?? [];
    arr.push(n.id);
    dottedChildrenOf.set(pid, arr);
  }
}

/* --------------------------------------------------------------- queries */

export const getNodeById = (id: string): OrgNode | undefined => byId.get(id);

/** Solid-line direct reports — people whose primary manager is `id`. */
export const getDirectReports = (id: string): OrgNode[] =>
  (childrenOf.get(id) ?? []).map((cid) => byId.get(cid)).filter((n): n is OrgNode => Boolean(n));

/** Dotted-line reports — people who also answer to `id` for a specific project,
 * even though their primary (solid-line) manager is someone else. */
export const getDottedReports = (id: string): OrgNode[] =>
  (dottedChildrenOf.get(id) ?? []).map((cid) => byId.get(cid)).filter((n): n is OrgNode => Boolean(n));

/** Nodes with no manager — the top(s) of the org. */
export const getRootNodes = (): OrgNode[] => NODES.filter((n) => n.parentId === null);

/** Every descendant id under `id` (solid line only), not including `id` itself. */
export const getDescendantIds = (id: string): string[] => {
  const out: string[] = [];
  const walk = (cur: string) => {
    for (const c of childrenOf.get(cur) ?? []) {
      out.push(c);
      walk(c);
    }
  };
  walk(id);
  return out;
};

/** Names of everyone under `id` — the bridge to the Overview bar graph's
 * `Member[]` roster, which is keyed by name rather than by OrgNode id. */
export const getSubtreeNames = (id: string): Set<string> =>
  new Set(getDescendantIds(id).map((cid) => byId.get(cid)?.name).filter((n): n is string => Boolean(n)));

/** Root → ... → parent chain for `id` (excludes `id` itself) — feeds the breadcrumb. */
export const getAncestorChain = (id: string): OrgNode[] => {
  const chain: OrgNode[] = [];
  let cur = byId.get(id)?.parentId ?? null;
  while (cur) {
    const n = byId.get(cur);
    if (!n) break;
    chain.unshift(n);
    cur = n.parentId;
  }
  return chain;
};

/** Subtree size + how many need help — powers the direct-reports list rows. */
export const getSubtreeSummary = (id: string): { count: number; belay: number } => {
  let count = 0;
  let belay = 0;
  for (const cid of getDescendantIds(id)) {
    count += 1;
    if (byId.get(cid)?.status !== 'active') belay += 1;
  }
  return { count, belay };
};

/** Every team touched by `id` or anyone under them — constrains a scoped
 * bar graph's Team filter to what's actually in view. */
export const getSubtreeTeams = (id: string): TeamKey[] => {
  const set = new Set<TeamKey>();
  const self = byId.get(id);
  self?.teams.forEach((t) => set.add(t as TeamKey));
  for (const cid of getDescendantIds(id)) {
    byId.get(cid)?.teams.forEach((t) => set.add(t as TeamKey));
  }
  return [...set];
};
