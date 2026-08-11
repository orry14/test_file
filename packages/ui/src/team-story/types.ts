import type { TeamDigest, TeamInsights } from '@ropeteam/contracts';

/** The digest as served: the stored artifact merged with its read-time insights. */
export type TeamStoryDigest = TeamDigest & TeamInsights;

export interface TeamStoryQuery {
  from?: string;
  window?: string;
  refresh?: boolean;
}

export interface TeamStoryAdjustArgs {
  insightKey: string;
  /** The digest's own window start — what "handled" is recorded against. */
  windowFrom?: string;
  acknowledge?: boolean;
  handled?: boolean;
}

/**
 * Everything the card reads and writes — injected per app (HTTP or IPC).
 * getDigest resolves null both for "no digest yet" and "not yours" (a plain
 * member's 403); the card renders nothing in either case, which is the only
 * honest thing to say. adjustItem rolls the row back on a rejection OR a
 * falsy resolve — a preload with no channel and a server "no" look the same.
 */
export interface TeamStoryDataSource {
  getDigest(query: TeamStoryQuery): Promise<TeamStoryDigest | null>;
  adjustItem(args: TeamStoryAdjustArgs): Promise<unknown>;
  onePager(query: TeamStoryQuery): Promise<{ markdown: string } | null>;
}
