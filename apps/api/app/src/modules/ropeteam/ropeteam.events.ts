/**
 * Domain events for the work↔chat seam. The report layer may not import the
 * chat domain (the S13 firewall), so everything that crosses — thread
 * retirement, room pings, the agents — rides an event defined HERE: chat may
 * import this file, this side may never import chat, and the ask/answer pair
 * lives here too so the mention agent can listen without touching chat code.
 */
export const ROPETEAM_EVENTS = {
  /** Sessions left a member's snapshot: retraction, purge, the floor or the cap. */
  SESSIONS_DROPPED: 'ropeteam.sessions-dropped',
  /** New session activity landed for some projects — card summaries changed. */
  WORK_ARRIVED: 'ropeteam.work-arrived',
  /** Two people edited the same files in one project this window. */
  COLLISION_DETECTED: 'ropeteam.collision-detected',
  /** A member's check-in raised a blocker while they work on a project. */
  BLOCKER_RAISED: 'ropeteam.blocker-raised',
  /** A project's daily recap text is ready to post. */
  RECAP_READY: 'ropeteam.recap-ready',
  /** A stuck member has a teammate whose shipped work may unblock them. */
  UNBLOCK_MATCHED: 'ropeteam.unblock-matched',
  /** Someone summoned @ropeteam in a channel. */
  AGENT_ASKED: 'ropeteam.agent-asked',
  /** The server-side agent wrote its answer. */
  AGENT_ANSWERED: 'ropeteam.agent-answered',
  /** A project doc (PRD or decision log) gained a revision. */
  PROJECT_DOC_SAVED: 'ropeteam.project-doc-saved',
  /** Someone was invited to collaborate on a project, or accepted an invitation. */
  PROJECT_ACCESS_CHANGED: 'ropeteam.project-access-changed',
} as const;

export interface SessionsDroppedEvent {
  orgId: string;
  memberId: string;
  sessionIds: string[];
}

export interface WorkArrivedEvent {
  orgId: string;
  /** Canonical project keys the arriving sessions touched. Deliberately no
   *  member id: the chat side fans this out on the ROOM door, which is not
   *  the member-visibility door. */
  projectKeys: string[];
}

export interface CollisionDetectedEvent {
  orgId: string;
  projectKey: string;
  /** The org-week bucket the pair collided in — the announce dedupe window. */
  windowFrom: string;
  /** Member ids sorted, so a pair has one identity per window. */
  pairs: { a: string; b: string; sharedDirs: string[] }[];
}

export interface BlockerRaisedEvent {
  orgId: string;
  memberId: string;
  /** The project the member is on right now — where the relay posts. */
  projectKey: string;
  ts: string;
  /** The member's own words, already floored and capped at ingest. */
  text: string;
}

export interface RecapReadyEvent {
  orgId: string;
  projectKey: string;
  /** Local calendar day the recap covers, org timezone — the dedupe key. */
  day: string;
  text: string;
}

export interface UnblockMatchedEvent {
  orgId: string;
  /** The digest window the match came out of — the DM's dedupe scope. */
  windowFrom: string;
  /** Already gated for opt-out and visibility on the work side: the blocked
   *  member may see the solver, and neither has opted the matcher off. */
  matches: {
    blockedId: string;
    solverId: string;
    /** What the solver shipped, and where — the DM names both, no numbers. */
    solverTitle: string;
    project: string;
  }[];
}

export interface AgentAskedEvent {
  orgId: string;
  threadKey: string;
  actorId: string;
  actorRole?: string;
  /** The message text as posted — the listener strips the mention itself. */
  question: string;
}

export interface AgentAnsweredEvent {
  orgId: string;
  threadKey: string;
  text: string;
}

export interface ProjectDocSavedEvent {
  orgId: string;
  projectKey: string;
  projectName: string;
  kind: 'prd' | 'decisions';
  /** The revision just written — the announce dedupe key with project and kind. */
  rev: number;
  /** The revision's change note, already clamped — safe to post as-is. */
  note: string;
}

/**
 * A project collaboration grant moved. Carries only ids and the project's
 * display name — the notification side resolves people itself, the same way
 * every other producer here stays decoupled from the notification domain.
 */
export interface ProjectAccessChangedEvent {
  orgId: string;
  projectKey: string;
  projectName: string;
  /** Who the notification is for. */
  recipientId: string;
  /** Who acted. */
  actorId: string;
  change: 'invited' | 'accepted' | 'requested' | 'approved' | 'rejected';
}
