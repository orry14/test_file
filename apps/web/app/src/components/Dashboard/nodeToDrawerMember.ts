import type { OrgNode } from '@data/orgHierarchy';
import { buildMembers } from './TeamOverviewGraph';
import { stageFor, buildDrawerExtras } from '@components/Teams/ClimbFloors';
import { devToDrawerMember, type DrawerMember } from '@components/Teams/MemberDrawer';
import type { ApiDevSnapshot } from '@services/api';

/**
 * Bridges an org-hierarchy node to the DrawerMember shape MemberDetailContent
 * renders, so every node — not just individual contributors — gets a personal
 * snapshot (climb stage, tasks, activity, check-ins, usage).
 *
 * `ctx` decides where that snapshot comes from, and it is the whole point of
 * this signature:
 *
 *   real → the Ropeteam snapshot, or an empty card. Nothing else.
 *   demo → the fixture generator below.
 *
 * Real mode used to fall through to the generator too, which meant a real
 * colleague's card showed invented tasks, an invented repo and an invented
 * dollar cost, all seeded off their real user id — stable across reloads, so
 * indistinguishable from data. ClimbFloors was fixed for exactly this; this
 * bridge, which imports the same generator, was missed.
 */
export const nodeToDrawerMember = (
  node: OrgNode,
  ctx?: { isReal?: boolean; dev?: ApiDevSnapshot },
): DrawerMember => {
  if (ctx?.isReal) {
    // The roster name is canonical — the snapshot's copy can be stale.
    if (ctx.dev) return { ...devToDrawerMember(ctx.dev, node.cluster), name: node.name };
    // A real person with no device enrolled has reported no work. The card says
    // so — MemberDetailContent already renders "No tasks extracted yet" and
    // hides the project/usage tiles — rather than inventing a plausible day.
    return {
      id: node.id,
      name: node.name,
      avatarUrl: node.avatarUrl,
      team: node.cluster,
      presence: node.status === 'active' ? 'active' : 'idle',
      lastActivity: null,
      blocked: node.status === 'blocked',
      blockedReason: node.reason,
      needsInput: false,
      tasks: [],
      checkins: [],
    };
  }

  // Demo fixture. Keyed off the matching Member id where one exists (so a
  // person's mock data stays identical everywhere they show up); managers who
  // aren't in the Member roster (directors, the top of the org) still get
  // deterministic mock data seeded off their own node id.
  const match = buildMembers().find((m) => m.name === node.name);
  const seedId = match?.id ?? node.id;
  const extras = buildDrawerExtras(seedId, match?.tokens ?? 5_000_000);
  return {
    id: node.id,
    name: node.name,
    team: node.cluster,
    presence: node.status === 'blocked' ? 'idle' : 'active',
    lastActivity: null,
    climbStage: stageFor(seedId),
    blocked: node.status === 'blocked',
    blockedReason: node.reason,
    needsInput: false,
    currentProject: extras.project,
    repository: extras.repository,
    summary: extras.summary,
    tasks: extras.tasks,
    activity: extras.activity,
    checkins: extras.checkins,
    usage: extras.usage,
  };
};
