import type { TeamDigest, TeamInsight, TeamInsights } from '@ropeteam/contracts';

/** Edge families on the wall — each maps to a real relationship, never an invented one. */
export type ClimbEdgeKind = 'work' | 'team' | 'report' | 'belay';

export type ClimbInsightTone = 'danger' | 'warn' | 'good' | 'calm';

export interface ClimbRecentSession {
  id: string;
  title: string;
  project?: string;
  endedAt?: string;
}

/**
 * A climber as the wall needs them — presentation already resolved by each
 * app's adapter (status meta, team colour, dominant project), so the surface
 * never reaches into app stores or raw snapshots.
 */
export interface ClimbMember {
  id: string;
  name: string;
  avatarUrl?: string | null;
  /** Home team; '' or 'No team' both read as unassigned. */
  team: string;
  /** Every team they belong to — defaults to [team]. */
  teams?: string[];
  teamColor: string;
  managerId?: string | null;
  /** Dominant shared project this week — what the wall ropes by with one team. */
  project?: string;
  blocked: boolean;
  reason?: string;
  work?: string;
  statusLabel: string;
  statusColor: string;
  /** Slightly dims the disc — no check-in / quiet today. */
  quiet?: boolean;
  active: boolean;
  inSession: boolean;
  tokensToday: number;
  costToday: number;
  /** Sizing basis when there's no digest; defaults to tokensToday. */
  activityTokens?: number;
  /** The live sitting's text, if any. */
  now?: string;
  recent?: ClimbRecentSession[];
}

/** What the wrappers fetch: the digest plus the insight layer when present. */
export type ClimbDigest = TeamDigest & Partial<Pick<TeamInsights, 'insights' | 'allClear'>>;

export interface ClimbFacts {
  shipped: number;
  doing: number;
  blocked: number;
  impact: number;
}

/** A pair who touched the same project this window — digest ∪ live sessions. */
export interface ClimbWorkPair {
  a: string;
  b: string;
  projects: string[];
  churn: boolean;
}

/** The digest reshaped for the wall — see buildClimbSignals. */
export interface ClimbSignals {
  facts: Map<string, ClimbFacts>;
  insightsBy: Map<string, TeamInsight[]>;
  insights: TeamInsight[];
  workPairs: ClimbWorkPair[];
  /** Members whose reports actually fed the digest — everyone else is "no signal". */
  covered: Set<string>;
  maxImpact: number;
  windowLabel: string;
  windowFrom?: string;
  allClear: boolean;
}

export interface ClimbAdjustArgs {
  insightKey: string;
  windowFrom?: string;
  acknowledge?: boolean;
  handled?: boolean;
}

/** Everything the surface sends back out — injected per app (HTTP or IPC). */
export interface ClimbDataSource {
  /** Reject/throw to roll the finding back into the rail. */
  markInsightHandled(args: ClimbAdjustArgs): Promise<unknown>;
}
