// ─── Rope Team data contract ─────────────────────────────
// Mirrors mock/team-snapshot.json — the Tier-1/Tier-2 payload the website
// receives (never raw transcripts). Swapping the data source keeps these types.

export type DevStatus = 'active' | 'idle' | 'away';
export type ClimbStage = 'asking' | 'delegating' | 'orchestrating' | 'verifying';
export type CheckinType = 'doing' | 'blocker' | 'win' | 'note';

export interface UsageWindow {
  cost: number;
  tokens: number;
  requests: number;
  words: number;
  prompts: number;
  sessions?: unknown[];
}

export interface Windows {
  today: UsageWindow;
  yesterday: UsageWindow;
  week: UsageWindow;
  month: UsageWindow;
}

export interface TrailPoint {
  t: string;
  tok: number;
  label?: string;
}

export interface LiveSitting {
  project: string;
  sessionId: string;
  text: string;
  trail?: string[];
  startTs?: string;
  endTs?: string;
  tokens?: number;
  cost?: number;
}

export interface Checkin {
  ts: string;
  type: CheckinType;
  text: string;
}

export interface SubTask {
  summary: string;
  costUsd: number;
}

export interface SessionSummary {
  sessionId: string;
  title?: string;
  description?: string;
  project?: string;
  startedAt?: string;
  endedAt?: string;
  tokens?: { total: number };
  costUsd: number;
  private: boolean;
  subTasks?: SubTask[];
}

export interface PromptMix {
  framing: number;
  spec: number;
  verification: number;
  retry: number;
}

export interface AnchorForBlocker {
  devId: string;
  reason: string;
}

export interface JudgmentSignals {
  promptMix?: PromptMix;
  leverageRatio?: number;
  closureRate?: number;
  anchorAdoption?: number;
  climbStage?: ClimbStage;
  divergenceFlag?: boolean;
  anchorForBlocker?: AnchorForBlocker;
}

export interface LastShot {
  ts: string;
  sessionId?: string;
  caption?: string;
  dataUrl?: string | null;
}

export interface DevSnapshot {
  id: string;
  name: string;
  role: string;
  initials: string;
  status: DevStatus;
  lastActivity: string | null;
  sharesFirst?: boolean;
  windows: Windows;
  live: LiveSitting | null;
  trail: TrailPoint[];
  lastShot: LastShot | null;
  sessions: SessionSummary[];
  checkins: Checkin[];
  signals: JudgmentSignals;
  privateSessionCount?: number;
  privateTotalCostUsd?: number;
}

export interface Anchor {
  sessionId: string;
  devId: string;
  title: string;
  project: string;
  costUsd: number;
  structure: string;
  adoptedBy: string[];
}

export interface Rollup {
  memberCount: number;
  activeNow: number;
  idle: number;
  away: number;
  today: { cost: number; tokens: number; requests: number; prompts: number };
  week: { cost: number; tokens: number };
}

export interface TeamSnapshot {
  protocol?: string;
  generatedAt: string;
  note?: string;
  rollup: Rollup;
  team: Record<string, DevSnapshot>;
  anchors: Anchor[];
}

export interface BelayAlert {
  dev: DevSnapshot;
  blocker?: Checkin;
  anchor?: { helper: DevSnapshot; reason: string };
}

export interface TwinResult {
  text: string;
  source: 'model' | 'fallback';
}
