import { fmtTokens } from '@data/format';
import type { CheckinStatus, TeamKey } from '@ropeteam/ui';

/**
 * The graph itself now lives in @ropeteam/ui (the Overview page is shared with
 * the desktop app). This module keeps the web-wide vocabulary its many
 * importers read from here — the palette and status metadata re-exported from
 * the package, plus the demo fixture roster, which is web-only.
 */
export {
  CORAL,
  STATUS_META,
  STATUS_ORDER,
  teamColor,
  type CheckinStatus,
  type TeamKey,
} from '@ropeteam/ui';

// Re-exported for the pages that already import it from here.
export { fmtTokens };

export interface Member {
  id: string;
  name: string;
  team: TeamKey;
  /**
   * Profile photo — a `data:` URL from the roster (real mode). Absent (or empty)
   * → avatar surfaces fall back to initials, so it never breaks.
   */
  avatarUrl?: string;
  /** "Consumption" — context tokens burned over a rolling 7 days. */
  tokens: number;
  /**
   * The same figure over the calendar week (Monday 00:00 → now), which is what
   * the graph shows by default. Kept separate rather than replacing `tokens`
   * because the consumption leaderboard and other callers still rank on the
   * rolling span — absent when the device is too old to report it, in which
   * case the basis toggle falls back to `tokens`.
   */
  tokensCalendar?: number;
  /** Closure rate 0–100. */
  closure: number;
  blocked: boolean;
  status: CheckinStatus;
  /** What they're currently working on — shown in the table's "Working on" column. */
  work?: string;
  reason?: string;
  /**
   * How far up the climb they are. Real mode fills this from Ropeteam's own
   * `signals.climbStage`; absent means no device is reporting, so there is no
   * signal and the climb view should not place them on a floor.
   */
  climbStage?: 'asking' | 'delegating' | 'orchestrating' | 'verifying';
}

const TEAM_KEYS: TeamKey[] = ['Growth', 'Infra', 'Data', 'Design', 'Platform', 'Mobile'];

/**
 * The six who need help — named, with a human reason + closure rate.
 *
 * Ids here are the SAME ids @data/orgHierarchy gives these people (`b0`…`b5`
 * for the belay list, `f0`…`f45` for the filler below, in the same order). One
 * id space for one person: anything that joins the roster to the hierarchy —
 * or links out to a person's page — can key on the id instead of matching on
 * name. If you add or reorder people, change both files together.
 */
const BLOCKED: Member[] = [
  { id: 'b0', name: 'Maya P.', team: 'Growth', tokens: 231_000_000, closure: 41, blocked: true, status: 'blocked', reason: 'deploy pipeline — 3 retries' },
  { id: 'b1', name: 'Nia G.', team: 'Data', tokens: 118_000_000, closure: 42, blocked: true, status: 'blocked', reason: 'circling on flaky test' },
  { id: 'b2', name: 'Leo L.', team: 'Infra', tokens: 112_000_000, closure: 55, blocked: true, status: 'blocked', reason: 'same auth error, reopened 4×' },
  { id: 'b3', name: 'Tara S.', team: 'Design', tokens: 74_000_000, closure: 39, blocked: true, status: 'blocked', reason: 'cost climbing, no closure' },
  { id: 'b4', name: 'Bo M.', team: 'Data', tokens: 46_000_000, closure: 48, blocked: true, status: 'blocked', reason: 'stuck on migration' },
  { id: 'b5', name: 'Kai S.', team: 'Infra', tokens: 21_000_000, closure: 43, blocked: true, status: 'blocked', reason: 'rope slack — quiet 9 days' },
];

const FILLER_NAMES = [
  'Ana R.', 'Ben T.', 'Cara V.', 'Dev N.', 'Eli K.', 'Fay O.', 'Gus P.', 'Hana W.',
  'Ike J.', 'Jo A.', 'Kim D.', 'Lars M.', 'Mira B.', 'Ned C.', 'Ozzy F.', 'Priya S.',
  'Quin L.', 'Rae H.', 'Sam E.', 'Tom Y.', 'Uma G.', 'Vik R.', 'Wes T.', 'Xan P.',
  'Yara N.', 'Zed K.', 'Ava C.', 'Bao L.', 'Cy M.', 'Dara O.', 'Emi T.', 'Finn R.',
  'Gia H.', 'Hugo B.', 'Ira D.', 'Jax W.', 'Kira P.', 'Lena F.', 'Milo S.', 'Nell A.',
  'Omar V.', 'Pax N.', 'Rhea G.', 'Soren K.', 'Tess R.', 'Uri M.',
];

// What each (non-blocked) member is currently working on — the "Working on" column.
const WORK = [
  'Reviewing PR #482',
  'OTP rate-limit fix',
  'Onboarding wizard copy',
  'Digest endpoint tests',
  'Session-cache refactor',
  'Webhook flakiness on staging',
  'Jira sync polish',
  'Twin voice-call overlay',
  'Bitbucket connector cleanup',
  'Gmail extraction tweaks',
  'Dashboard graph polish',
  'Roster table pagination',
  'Auth guard hardening',
  'Cosmos query tuning',
  'Design tokens pass',
  'Mobile nav rework',
  'Notification badges',
  'Search-bar wiring',
  'Closure-rate metric',
  'Heatmap deprecation',
];

/** Deterministic pseudo-random in [0,1) — stable across reloads (no Math.random). */
const rand = (i: number) => {
  const x = Math.sin((i + 1) * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

export const buildMembers = (): Member[] => {
  const filler: Member[] = FILLER_NAMES.map((name, i) => {
    const r = rand(i);
    const r2 = rand(i + 100);
    const r3 = rand(i + 200);
    const status: CheckinStatus =
      r3 < 0.5 ? 'checked-in' : r3 < 0.72 ? 'in-progress' : r3 < 0.86 ? 'needs-input' : 'idle';
    return {
      // Same id the org hierarchy gives this person — see BLOCKED above.
      id: `f${i}`,
      name,
      team: TEAM_KEYS[i % TEAM_KEYS.length],
      // Long-tail distribution: a few heavy consumers, a long low tail.
      tokens: Math.round(2.6e8 * Math.pow(0.945, i) * (0.65 + 0.7 * r)),
      closure: Math.round(45 + 45 * r2),
      blocked: false,
      status,
      work: WORK[i % WORK.length],
    };
  });
  return [...BLOCKED, ...filler];
};
