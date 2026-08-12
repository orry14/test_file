/**
 * Domain events RopeteamService emits. The report layer may not import the
 * chat domain (the S13 firewall), so anything chat must do when sessions die
 * — retiring their threads — subscribes here instead.
 */
export const ROPETEAM_EVENTS = {
  /** Sessions left a member's snapshot: retraction, purge, the floor or the cap. */
  SESSIONS_DROPPED: 'ropeteam.sessions-dropped',
  /** New session activity landed for some projects — card summaries changed. */
  WORK_ARRIVED: 'ropeteam.work-arrived',
} as const;

export interface SessionsDroppedEvent {
  orgId: string;
  memberId: string;
  sessionIds: string[];
}

export interface WorkArrivedEvent {
  orgId: string;
  memberId: string;
  /** Canonical project keys the arriving sessions touched. */
  projectKeys: string[];
}
