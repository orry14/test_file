import type { DevSnapshot, OneOnOnePrep, WorkReport } from '@ropeteam/contracts';

/**
 * The member-analytics surface as one shared page plus injected IO. The page
 * is presentational: everything it fetches goes through this interface, and
 * each app maps it onto the transport it already has (the web's HTTP client,
 * the desktop's tokenAPI IPC).
 */

export type AnalyticsWindowKey = 'today' | 'week' | 'month' | 'quarter' | 'year' | 'all';

export const ANALYTICS_WINDOWS: { k: AnalyticsWindowKey; label: string }[] = [
  { k: 'today', label: 'Today' },
  { k: 'week', label: 'This Week' },
  { k: 'month', label: 'This Month' },
  { k: 'quarter', label: 'Quarter' },
  { k: 'year', label: 'Year' },
  { k: 'all', label: 'All Time' },
];

export interface AnalyticsReportRequest {
  memberId: string;
  /** Window start, floored by the page so the server cache key is stable within a day. */
  from?: string;
  window: string;
  /** Explicit business date — the Today window and its day-flip ask by date. */
  date?: string;
}

export interface AnalyticsStoryRequest {
  memberId: string;
  from?: string;
  window: string;
  /** Set by the Regenerate button only — forces a fresh generation. */
  refresh?: boolean;
}

/**
 * The story read, normalised across transports. The web maps HTTP statuses
 * (422/403/503) and the desktop maps IPC error strings — both end in one of
 * these, so the card never sees a transport.
 */
export type AnalyticsStoryResult =
  | { kind: 'done'; narrative: string; createdAt?: string }
  | { kind: 'empty' }
  | { kind: 'insufficient' }
  | { kind: 'error'; message: string };

export interface AnalyticsPrepRequest {
  memberId: string;
  from?: string;
  window: string;
}

export interface AnalyticsAdjustRequest {
  memberId: string;
  itemTitle: string;
  windowFrom?: string;
  impact: number;
}

export interface AnalyticsDataSource {
  /** One member's snapshot; null = nothing synced yet (a host may substitute its own sample). */
  getMember(memberId: string): Promise<DevSnapshot | null>;
  /** Everyone the viewer can see, for the pooled chart baselines. Empty = no reference lines. */
  getTeam(): Promise<DevSnapshot[]>;
  /** Cached report or null (null = keep polling, then empty). Reject to show the error state. */
  getReport(req: AnalyticsReportRequest): Promise<WorkReport | null>;
  getStory(req: AnalyticsStoryRequest): Promise<AnalyticsStoryResult>;
  /** Cached prep or null. Reject to show the error state. */
  getPrep(req: AnalyticsPrepRequest): Promise<OneOnOnePrep | null>;
  /** Persist an impact correction. Reject to revert the dots and say "not saved". */
  adjustItem(req: AnalyticsAdjustRequest): Promise<void>;
  /** Who opened MY stored conversations — the member-visible half of the
   *  transcript access log. Self only; the server enforces it. */
  getTranscriptViews?(): Promise<{
    views: {
      viewerId: string;
      viewerName: string;
      sessionId: string;
      at: string;
      kind?: 'view' | 'prep';
    }[];
  } | null>;
}
