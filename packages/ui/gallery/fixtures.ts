import type {
  Checkin,
  DevSnapshot,
  JudgmentSignals,
  LiveSitting,
  ModelUsage,
  OneOnOnePrep,
  ProjectUsage,
  SessionSummary,
  TrailPoint,
  UsageWindow,
  Windows,
  WorkReport,
} from '@ropeteam/contracts';
import type {
  AnalyticsDataSource,
  ChatDataSource,
  ChatDirectory,
  ChatMessage,
  ChatReaction,
  ClimbDataSource,
  ClimbDigest,
  ClimbMember,
} from '../src';
import { dominantProject, recentSharedSessions } from '../src';

const NOW = Date.now();
const H = 3_600_000;
const D = 24 * H;
const iso = (msAgo: number): string => new Date(NOW - msAgo).toISOString();

// Deterministic wobble so charts have shape without a random seed.
const wob = (i: number, base: number, amp: number): number =>
  Math.max(0, Math.round(base + Math.sin(i * 1.7) * amp + Math.cos(i * 0.6) * amp * 0.5));

const shotUri = (label: string, bg: string): string => {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='640' height='400'>` +
    `<rect width='640' height='400' fill='${bg}'/>` +
    `<rect x='24' y='24' width='592' height='40' rx='8' fill='rgba(255,255,255,0.08)'/>` +
    `<rect x='24' y='88' width='360' height='288' rx='8' fill='rgba(255,255,255,0.05)'/>` +
    `<rect x='408' y='88' width='208' height='140' rx='8' fill='rgba(255,255,255,0.05)'/>` +
    `<rect x='408' y='252' width='208' height='124' rx='8' fill='rgba(255,255,255,0.05)'/>` +
    `<text x='320' y='210' fill='rgba(255,255,255,0.65)' font-family='monospace' font-size='22' text-anchor='middle'>${label}</text>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

const avatarUri = (initials: string): string => {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96'>` +
    `<rect width='96' height='96' fill='#2a2f3a'/>` +
    `<text x='48' y='60' fill='#ececec' font-family='sans-serif' font-size='34' text-anchor='middle'>${initials}</text>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

export const mountainSrc: string = (() => {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='1600' height='900'>` +
    `<rect width='1600' height='900' fill='#14161c'/>` +
    `<polygon points='0,900 340,360 620,700 900,220 1220,640 1600,320 1600,900' fill='#1d2029'/>` +
    `<polygon points='0,900 220,560 520,820 860,420 1180,760 1450,520 1600,640 1600,900' fill='#252935'/>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
})();

const modelsOf = (cost: number, tokens: number): ModelUsage[] => [
  { name: 'claude-opus-4-6', cost: cost * 0.72, tokens: Math.round(tokens * 0.55), requests: Math.round(tokens / 1400) },
  { name: 'claude-haiku-4-5', cost: cost * 0.28, tokens: Math.round(tokens * 0.45), requests: Math.round(tokens / 900) },
];

const projectsOf = (names: string[], cost: number, tokens: number): ProjectUsage[] =>
  names.map((name, i) => {
    const share = (names.length - i) / ((names.length * (names.length + 1)) / 2);
    const t = Math.round(tokens * share);
    return {
      name,
      cost: cost * share,
      tokens: t,
      requests: Math.round(t / 1100),
      inputTokens: Math.round(t * 0.22),
      outputTokens: Math.round(t * 0.13),
      cacheWriteTokens: Math.round(t * 0.18),
      cacheReadTokens: Math.round(t * 0.47),
    };
  });

const winOf = (tokens: number, cost: number, prompts: number, projects: string[], fromDaysAgo: number): UsageWindow => ({
  cost,
  tokens,
  requests: Math.round(tokens / 1000),
  words: prompts * 34,
  prompts,
  inputTokens: Math.round(tokens * 0.22),
  outputTokens: Math.round(tokens * 0.13),
  cacheWriteTokens: Math.round(tokens * 0.18),
  cacheReadTokens: Math.round(tokens * 0.47),
  models: modelsOf(cost, tokens),
  projects: projectsOf(projects, cost, tokens),
  fromMs: NOW - fromDaysAgo * D,
});

const windowsOf = (scale: number, projects: string[]): Windows => ({
  today: winOf(Math.round(310_000 * scale), 9.4 * scale, Math.round(38 * scale), projects, 1),
  yesterday: winOf(Math.round(280_000 * scale), 8.1 * scale, Math.round(31 * scale), projects, 2),
  week: winOf(Math.round(1_900_000 * scale), 61 * scale, Math.round(212 * scale), projects, 7),
  month: winOf(Math.round(7_400_000 * scale), 236 * scale, Math.round(840 * scale), projects, 30),
  quarter: winOf(Math.round(19_000_000 * scale), 590 * scale, Math.round(2300 * scale), projects, 90),
  year: winOf(Math.round(46_000_000 * scale), 1420 * scale, Math.round(6100 * scale), projects, 365),
  all: winOf(Math.round(52_000_000 * scale), 1580 * scale, Math.round(6900 * scale), projects, 480),
  weekCalendar: winOf(Math.round(1_100_000 * scale), 36 * scale, Math.round(120 * scale), projects, 4),
  monthCalendar: winOf(Math.round(2_600_000 * scale), 84 * scale, Math.round(300 * scale), projects, 11),
});

const trailOf = (scale: number, phase: number): TrailPoint[] =>
  Array.from({ length: 48 }, (_, i) => {
    const hoursAgo = 47 - i;
    const hour = new Date(NOW - hoursAgo * H).getHours();
    const awake = hour >= 9 && hour <= 19;
    const tok = awake ? wob(i + phase, 24_000 * scale, 15_000 * scale) : 0;
    return {
      t: iso(hoursAgo * H),
      tok,
      cost: tok / 33_000,
      words: Math.round(tok / 700),
    };
  });

const dailyTrailOf = (scale: number, phase: number): TrailPoint[] =>
  Array.from({ length: 150 }, (_, i) => {
    const daysAgo = 149 - i;
    const weekend = [0, 6].includes(new Date(NOW - daysAgo * D).getDay());
    const tok = weekend ? 0 : wob(i + phase, 260_000 * scale, 170_000 * scale);
    return { t: iso(daysAgo * D), tok, cost: tok / 33_000, words: Math.round(tok / 700) };
  });

interface SessionSpec {
  n: number;
  project: string;
  title: string;
  description?: string;
  daysAgo: number;
  spanDays?: number;
  cost: number;
  subTasks?: { summary: string; costUsd: number; resolved?: boolean }[];
  shotLabel?: string;
  priv?: boolean;
}

const sessionOf = (memberId: string, s: SessionSpec): SessionSummary => ({
  sessionId: `${memberId}-s${s.n}`,
  title: s.title,
  description: s.description,
  project: s.project,
  startedAt: iso((s.daysAgo + (s.spanDays ?? 0)) * D + 5 * H),
  endedAt: iso(s.daysAgo * D + 2 * H),
  tokens: { total: Math.round(s.cost * 31_000) },
  costUsd: s.cost,
  private: s.priv ?? false,
  subTasks: s.subTasks,
  shot: s.shotLabel
    ? { ts: iso(s.daysAgo * D + 2 * H), caption: s.shotLabel, dataUrl: shotUri(s.shotLabel, '#1b2130') }
    : undefined,
});

const signalsOf = (stage: JudgmentSignals['climbStage'], extra?: Partial<JudgmentSignals>): JudgmentSignals => ({
  promptMix: { framing: 0.3, spec: 0.4, verification: 0.2, retry: 0.1 },
  leverageRatio: 41,
  closureRate: 0.78,
  anchorAdoption: 0.4,
  climbStage: stage,
  ...extra,
});

const dev = (args: {
  id: string;
  name: string;
  role: string;
  managerId: string | null;
  status: DevSnapshot['status'];
  lastActiveMins: number;
  scale: number;
  phase: number;
  projects: string[];
  live: LiveSitting | null;
  sessions: SessionSpec[];
  checkins: Checkin[];
  signals: JudgmentSignals;
  shotLabel?: string;
}): DevSnapshot => {
  const initials = args.name
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const sessions = args.sessions.map((s) => sessionOf(args.id, s));
  return {
    id: args.id,
    name: args.name,
    email: `${args.name.split(' ')[0].toLowerCase()}@ropeteam.ai`,
    managerId: args.managerId,
    role: args.role,
    initials,
    avatarDataUrl: avatarUri(initials),
    status: args.status,
    lastActivity: iso(args.lastActiveMins * 60_000),
    windows: windowsOf(args.scale, args.projects),
    live: args.live,
    trail: trailOf(args.scale, args.phase),
    dailyTrail: dailyTrailOf(args.scale, args.phase),
    timezone: 'Asia/Kolkata',
    lastShot: args.shotLabel
      ? {
          ts: iso(3 * H),
          sessionId: sessions[0]?.sessionId,
          caption: args.shotLabel,
          dataUrl: shotUri(args.shotLabel, '#20242f'),
        }
      : null,
    sessions,
    checkins: args.checkins,
    checkinCalls: [
      {
        id: `${args.id}-call1`,
        ts: iso(6 * H),
        summary: `${args.name.split(' ')[0]} is on ${args.projects[0]} today; no blockers raised on the call.`,
        transcript: [
          { role: 'assistant', text: 'Morning — what are you picking up today?' },
          { role: 'user', text: `Carrying on with ${args.projects[0]}, aiming to land it before the standup tomorrow.` },
          { role: 'assistant', text: 'Anything in the way?' },
          { role: 'user', text: 'Nothing yet. Yesterday’s review comments are all addressed.' },
        ],
      },
    ],
    signals: args.signals,
    models: modelsOf(61 * args.scale, 1_900_000 * args.scale),
    privateSessionCount: 1,
    privateTotalCostUsd: 4.2,
  };
};

export const devs: DevSnapshot[] = [
  dev({
    id: 'm1',
    name: 'Asha Nair',
    role: 'Platform Lead',
    managerId: null,
    status: 'active',
    lastActiveMins: 2,
    scale: 1.4,
    phase: 0,
    projects: ['ropeteam-api', 'contracts'],
    live: {
      project: 'ropeteam-api',
      sessionId: 'm1-s1',
      text: 'Wiring the digest cache through the new report reader',
      trail: ['Read the digest store', 'Sketched the cache key', 'Running the ingest tests'],
      startTs: iso(1.4 * H),
      tokens: 184_000,
      cost: 5.6,
    },
    sessions: [
      { n: 1, project: 'ropeteam-api', title: 'Digest cache behind the report reader', description: 'One cache key per window; misses fall through to the generator.', daysAgo: 0, cost: 11.2, subTasks: [
        { summary: 'Key the cache on (org, windowFrom)', costUsd: 3.1, resolved: true },
        { summary: 'Invalidate on report ingest', costUsd: 4.4, resolved: true },
        { summary: 'Backfill misses from the store', costUsd: 3.7, resolved: false },
      ], shotLabel: 'ropeteam-api · digest cache' },
      { n: 2, project: 'contracts', title: 'Window fromMs marker on the sync contract', daysAgo: 1, cost: 6.8, subTasks: [
        { summary: 'Add fromMs to UsageWindow', costUsd: 2.2, resolved: true },
        { summary: 'Floor the aggregates on ingest', costUsd: 4.6, resolved: true },
      ] },
      { n: 3, project: 'ropeteam-api', title: 'Retention cap on session shots', daysAgo: 2, spanDays: 1, cost: 9.1, shotLabel: 'ropeteam-api · shots' },
      { n: 4, project: 'ropeteam-api', title: 'Presigned shot reads', daysAgo: 4, cost: 7.4 },
      { n: 5, project: 'side-quest', title: 'Private spike', daysAgo: 3, cost: 4.2, priv: true },
    ],
    checkins: [
      { ts: iso(5 * H), type: 'doing', text: 'Digest cache — reader path today, writer tomorrow.' },
      { ts: iso(26 * H), type: 'win', text: 'fromMs marker landed; old clients degrade cleanly.' },
      { ts: iso(50 * H), type: 'note', text: 'Shot retention needs a decision on the 30-day cap.' },
    ],
    signals: signalsOf('orchestrating'),
    shotLabel: 'ropeteam-api · digest cache',
  }),
  dev({
    id: 'm2',
    name: 'Noah Varkey',
    role: 'Product Engineer',
    managerId: 'm1',
    status: 'active',
    lastActiveMins: 9,
    scale: 1.0,
    phase: 3,
    projects: ['ropeteam-web', 'ropeteam-ui'],
    live: null,
    sessions: [
      { n: 1, project: 'ropeteam-web', title: 'Analytics window picker keeps its state across members', daysAgo: 0, cost: 8.3, subTasks: [
        { summary: 'Lift the window key to the route', costUsd: 3.9, resolved: true },
        { summary: 'Restore on back navigation', costUsd: 4.4, resolved: true },
      ], shotLabel: 'ropeteam-web · analytics' },
      { n: 2, project: 'ropeteam-ui', title: 'Shot strip lightbox escapes the card backdrop', daysAgo: 1, cost: 12.6, shotLabel: 'ropeteam-ui · lightbox', subTasks: [
        { summary: 'Portal the lightbox to body', costUsd: 6.2, resolved: true },
        { summary: 'Restore focus on close', costUsd: 2.1, resolved: true },
        { summary: 'Keyboard arrows between shots', costUsd: 4.3, resolved: true },
      ] },
      { n: 3, project: 'ropeteam-web', title: 'Feed filter chips', daysAgo: 3, cost: 5.1 },
      { n: 4, project: 'ropeteam-ui', title: 'Wall card team band pooling', daysAgo: 5, spanDays: 2, cost: 9.8 },
    ],
    checkins: [
      { ts: iso(4 * H), type: 'win', text: 'Lightbox portal shipped — screenshots finally open crisp.' },
      { ts: iso(28 * H), type: 'doing', text: 'Window picker state, then the feed chips polish.' },
    ],
    signals: signalsOf('delegating', { closureRate: 0.86 }),
    shotLabel: 'ropeteam-ui · lightbox',
  }),
  dev({
    id: 'm3',
    name: 'Mira Thomas',
    role: 'Frontend Engineer',
    managerId: 'm1',
    status: 'idle',
    lastActiveMins: 95,
    scale: 0.7,
    phase: 7,
    projects: ['ropeteam-web'],
    live: null,
    sessions: [
      { n: 1, project: 'ropeteam-web', title: 'Org tree drag re-parenting', description: 'Dragging a member onto a manager updates the reporting line.', daysAgo: 0, spanDays: 2, cost: 16.4, subTasks: [
        { summary: 'Ghost row while dragging', costUsd: 4.1, resolved: true },
        { summary: 'Optimistic move, rollback on 409', costUsd: 7.7, resolved: false },
        { summary: 'Keyboard fallback', costUsd: 4.6, resolved: false },
      ] },
      { n: 2, project: 'ropeteam-web', title: 'Empty states for the demo org', daysAgo: 4, cost: 3.9, shotLabel: 'ropeteam-web · empty states' },
    ],
    checkins: [
      { ts: iso(3 * H), type: 'blocker', text: 'Move endpoint 409s on every second drag — suspect the tree version header.' },
      { ts: iso(27 * H), type: 'doing', text: 'Org tree drag — the optimistic path first.' },
    ],
    signals: signalsOf('verifying', {
      divergenceFlag: true,
      anchorForBlocker: { devId: 'm1', reason: 'Asha wrote the tree version check this drag keeps tripping.' },
    }),
    shotLabel: 'ropeteam-web · org tree',
  }),
  dev({
    id: 'm4',
    name: 'Jonas Peter',
    role: 'Infra Engineer',
    managerId: 'm1',
    status: 'away',
    lastActiveMins: 3 * 24 * 60,
    scale: 0.35,
    phase: 11,
    projects: ['deploy'],
    live: null,
    sessions: [
      { n: 1, project: 'deploy', title: 'Railway build cache warmers', daysAgo: 3, cost: 6.2 },
      { n: 2, project: 'deploy', title: 'DMG notarisation retry loop', daysAgo: 6, cost: 8.9 },
    ],
    checkins: [{ ts: iso(3 * D), type: 'note', text: 'Out Wed–Fri; the deploy runbook covers the release.' }],
    signals: signalsOf('asking', { leverageRatio: 18, closureRate: 0.55 }),
  }),
  dev({
    id: 'm5',
    name: 'Devika Raj',
    role: 'Full-stack Engineer',
    managerId: 'm1',
    status: 'active',
    lastActiveMins: 1,
    scale: 1.1,
    phase: 15,
    projects: ['ropeteam-desktop', 'ropeteam-ui'],
    live: {
      project: 'ropeteam-desktop',
      sessionId: 'm5-s1',
      text: 'Chasing the tray icon flicker on theme change',
      trail: ['Reproduced on the light flip', 'Bisected to the nativeTheme listener'],
      startTs: iso(0.6 * H),
      tokens: 62_000,
      cost: 2.1,
    },
    sessions: [
      { n: 1, project: 'ropeteam-desktop', title: 'Tray icon follows the system theme', daysAgo: 0, cost: 7.7, shotLabel: 'desktop · tray', subTasks: [
        { summary: 'Listen on nativeTheme updated', costUsd: 3.2, resolved: true },
        { summary: 'Debounce the flicker', costUsd: 4.5, resolved: false },
      ] },
      { n: 2, project: 'ropeteam-ui', title: 'Member detail card usage toggle', daysAgo: 1, cost: 5.4, shotLabel: 'ropeteam-ui · detail card' },
      { n: 3, project: 'ropeteam-desktop', title: 'IPC chat adapter reconnect', daysAgo: 2, spanDays: 1, cost: 13.8, subTasks: [
        { summary: 'Resubscribe on socket ready', costUsd: 5.9, resolved: true },
        { summary: 'Replay the unread counts', costUsd: 7.9, resolved: true },
      ] },
      { n: 4, project: 'ropeteam-ui', title: 'Climb rail hover focus', daysAgo: 5, cost: 6.6 },
    ],
    checkins: [
      { ts: iso(2 * H), type: 'doing', text: 'Tray flicker, then back on the chat reconnect edge cases.' },
      { ts: iso(30 * H), type: 'win', text: 'Chat reconnect replays unreads — no more stale dots.' },
    ],
    signals: signalsOf('orchestrating', { anchorAdoption: 0.6 }),
    shotLabel: 'desktop · tray',
  }),
];

export const devsById: Record<string, DevSnapshot> = Object.fromEntries(devs.map((d) => [d.id, d]));

// ── analytics ───────────────────────────────────────────────────────────────

const reportFor = (d: DevSnapshot, windowLabel: string): WorkReport => {
  const shipped = d.sessions.filter((s) => !s.private).slice(0, 2);
  const items = shipped.map((s, i) => ({
    id: `${d.id}-it${i + 1}`,
    title: s.title ?? 'Untitled work',
    project: s.project ?? 'misc',
    status: (i === 0 ? 'shipped' : d.id === 'm3' ? 'blocked' : 'in_progress') as 'shipped' | 'in_progress' | 'blocked',
    bullets: [
      `Landed across ${(s.subTasks ?? []).length || 2} sub-threads on ${s.project}.`,
      'Verified against the synced session evidence before scoring.',
    ],
    rubric: {
      complexity: (i === 0 ? 4 : 3) as 4 | 3,
      impact: (i === 0 ? 4 : 2) as 4 | 2,
      execution: (i === 0 ? 4 : 3) as 4 | 3,
      executionLabel: (i === 0 ? 'solid' : 'hard-won') as 'solid' | 'hard-won',
      rationale: `Scored off ${s.sessionId}: steady sub-task closure, no retry spiral.`,
    },
    evidence: {
      sessionIds: [s.sessionId],
      blockIds: [`${d.id}-b${i + 1}`],
      costUsd: s.costUsd,
      tokens: s.tokens?.total,
      files: 9 + i * 4,
      commands: 21 + i * 6,
    },
    ...(d.id === 'm3' && i === 1
      ? { blocker: { text: 'Move endpoint 409s on every second drag.', since: iso(20 * H), suggestedAction: 'Pair with Asha on the tree version header.' } }
      : {}),
  }));
  return {
    id: `${d.id}-report`,
    memberId: d.id,
    windowFrom: iso(7 * D),
    windowTo: iso(0),
    windowLabel,
    windowTz: 'Asia/Kolkata',
    headline: `${d.name.split(' ')[0]} spent the window on ${d.sessions[0]?.project}: one piece shipped clean, one still in motion.`,
    items,
    days: [
      {
        date: new Date(NOW - D).toISOString().slice(0, 10),
        effort: { tokens: d.windows.yesterday.tokens, words: d.windows.yesterday.words },
        summary: 'Deep on the main thread of the week, mostly midday.',
        blocks: [
          {
            id: `${d.id}-b1`,
            sessionIds: [d.sessions[0]?.sessionId ?? ''],
            project: d.sessions[0]?.project ?? 'misc',
            band: 'midday',
            spanning: false,
            effort: { tokens: Math.round(d.windows.yesterday.tokens * 0.7) },
            headline: d.sessions[0]?.title ?? 'Main thread of the week',
            bullets: ['Carried the core change end to end.', 'Tests green before the hand-off.'],
            outcome: 'landed',
            outcomeReason: 'Sub-tasks closed and the session ended resolved.',
            itemIds: [`${d.id}-it1`],
          },
        ],
      },
      {
        date: new Date(NOW - 2 * D).toISOString().slice(0, 10),
        effort: { tokens: Math.round(d.windows.yesterday.tokens * 0.8) },
        blocks: [
          {
            id: `${d.id}-b2`,
            sessionIds: [d.sessions[1]?.sessionId ?? ''],
            project: d.sessions[1]?.project ?? 'misc',
            band: 'afternoon',
            spanning: true,
            since: new Date(NOW - 5 * D).toISOString().slice(0, 10),
            effort: { tokens: Math.round(d.windows.yesterday.tokens * 0.5) },
            headline: d.sessions[1]?.title ?? 'Second thread',
            bullets: ['Continued from earlier in the week.', 'Left in a resumable state.'],
            outcome: 'progressed',
            outcomeReason: 'Open sub-task remains; no churn signature.',
            itemIds: items[1] ? [`${d.id}-it2`] : [],
          },
        ],
      },
    ],
    model: 'claude-opus-4-6',
    source: 'device',
    evidence: { sessions: d.sessions.length, checkins: d.checkins.length, checkinCalls: 1 },
    createdAt: iso(2 * H),
  };
};

const prepFor = (d: DevSnapshot, windowLabel: string): OneOnOnePrep => ({
  id: `${d.id}-prep`,
  memberId: d.id,
  windowFrom: iso(7 * D),
  windowLabel,
  opener: `Open with the ${d.sessions[0]?.project} work — it carried the week and they said so themselves.`,
  wins: ['Shipped the main thread without a retry spiral.', 'Check-ins matched the session evidence all week.'],
  blockers: d.id === 'm3' ? ['The tree move endpoint 409s on every second drag — stuck since yesterday.'] : [],
  questions: ['The private-session share ticked up midweek — worth asking how the tooling feels, not what was in them.'],
  model: 'claude-opus-4-6',
  source: 'device',
  createdAt: iso(3 * H),
});

const wait = <T,>(v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), 250));

export const analyticsSource: AnalyticsDataSource = {
  getMember: (memberId) => wait(devsById[memberId] ?? null),
  getProjectWork: (projectKey) =>
    wait(
      Object.values(devsById)
        .slice(0, 3)
        .flatMap((d: any) =>
          (d.sessions ?? []).slice(0, 2).map((s: any) => ({
            ownerId: d.id,
            ownerName: d.name,
            session: { ...s, project: projectKey },
          })),
        ),
    ),
  search: (q) =>
    wait(
      Object.values(devsById)
        .slice(0, 2)
        .flatMap((d: any) => (d.sessions ?? []).slice(0, 1))
        .map((s: any, i: number) => ({
          kind: 'session' as const,
          rank: 1 - i * 0.1,
          memberId: s.ownerId ?? 'dev-1',
          sessionId: s.sessionId,
          title: `${s.title ?? 'Session'} — matches "${q}"`,
          project: s.project,
          endedAt: s.endedAt,
        })),
    ),
  getTeam: () => wait(devs),
  getReport: ({ memberId, window }) => {
    const d = devsById[memberId];
    return wait(d ? reportFor(d, window) : null);
  },
  getStory: ({ memberId, window }) => {
    const d = devsById[memberId];
    if (!d) return wait({ kind: 'empty' as const });
    return wait({
      kind: 'done' as const,
      narrative:
        `${d.name} spent ${window.toLowerCase()} anchored to ${d.sessions[0]?.project}. ` +
        'The main thread moved in steady, resolved sub-tasks rather than long retries, and the check-ins told the same story as the sessions. ' +
        'One piece shipped end to end; a second is parked in a resumable state. ' +
        (d.id === 'm3'
          ? 'The drag re-parenting work is genuinely stuck on a server-side conflict and is the one thing worth clearing this week.'
          : 'Nothing in the window needed rescue, and the spend tracked the shipped work rather than churn.'),
      createdAt: iso(H),
    });
  },
  getPrep: ({ memberId, window }) => {
    const d = devsById[memberId];
    return wait(d ? prepFor(d, window) : null);
  },
  adjustItem: () => wait(undefined),
};

// ── chat ────────────────────────────────────────────────────────────────────

const ME = 'm1';
const nameOf = (id: string): string => devsById[id]?.name ?? id;

let chatSeq = 0;
const msg = (threadKey: string, fromId: string, minsAgo: number, text: string, extra?: Partial<ChatMessage>): ChatMessage => ({
  id: `c${++chatSeq}`,
  threadKey,
  fromId,
  text,
  createdAt: iso(minsAgo * 60_000),
  fromName: nameOf(fromId),
  fromAvatarUrl: devsById[fromId]?.avatarDataUrl,
  ...extra,
});

const threads: Record<string, ChatMessage[]> = {
  'ch-general': [
    msg('ch-general', 'm2', 260, 'Lightbox portal is in — screenshots open above the card blur now.'),
    msg('ch-general', 'm1', 240, 'Nice. Does it survive the light theme flip?', {
      reactions: [{ emoji: '👍', count: 2, mine: false, userIds: ['m2', 'm5'] }],
    }),
    msg('ch-general', 'm2', 232, 'Yes — it reads the tokens, not the theme attribute.'),
    msg('ch-general', 'm5', 180, 'Tray flicker bisected to the nativeTheme listener. Debounce going in after lunch.', {
      replyCount: 2,
      lastReplyAt: iso(150 * 60_000),
    }),
    msg('ch-general', 'm3', 75, 'Anyone hit a 409 storm on the org move endpoint? Every second drag fails.', {
      reactions: [{ emoji: '👀', count: 1, mine: true, userIds: ['m1'] }],
    }),
    msg('ch-general', 'm1', 60, 'That will be the tree version header — grab me after standup.'),
  ],
  'ch-builds': [
    msg('ch-builds', 'm4', 3 * 24 * 60, 'DMG notarisation retries are live; three flakes recovered overnight.'),
    msg('ch-builds', 'm1', 2 * 24 * 60, 'Web deploy went out with the retention cap. Watch the shot storage graph.'),
  ],
  'dm-m2': [
    msg('dm-m2', 'm2', 130, 'The window picker state PR is up when you have a minute.', { toId: ME }),
    msg('dm-m2', ME, 110, 'Looking after lunch — leave the feed chips for tomorrow.', { toId: 'm2' }),
  ],
  'dm-m3': [msg('dm-m3', 'm3', 70, 'If the 409 thing is the version header I owe you a coffee.', { toId: ME })],
  'dm-m4': [],
  'dm-m5': [msg('dm-m5', 'm5', 45, 'Chat reconnect edge cases all pass on the desktop build now.', { toId: ME })],
};

const chatReplies: Record<string, ChatMessage[]> = {
  [threads['ch-general'][3].id]: [
    msg('ch-general', 'm1', 170, 'Debounce at 150ms was enough on the last one of these.'),
    msg('ch-general', 'm5', 150, 'Trying 120 first — the icon swap itself costs a frame.'),
  ],
};

const directory: ChatDirectory = {
  channels: [
    { threadKey: 'ch-general', name: 'general', unread: true, preview: 'That will be the tree version header…', lastMessageAt: iso(60 * 60_000) },
    { threadKey: 'ch-builds', name: 'builds', unread: false, preview: 'Watch the shot storage graph.', lastMessageAt: iso(2 * 24 * 60 * 60_000) },
  ],
  people: devs
    .filter((d) => d.id !== ME)
    .map((d) => {
      const t = threads[`dm-${d.id}`] ?? [];
      const last = t[t.length - 1];
      return {
        userId: d.id,
        name: d.name,
        threadKey: `dm-${d.id}`,
        unread: d.id === 'm3',
        preview: last?.text ?? '',
        lastMessageAt: last?.createdAt ?? null,
        avatarUrl: d.avatarDataUrl,
      };
    }),
  sessions: [],
  me: { userId: ME, name: nameOf(ME), avatarUrl: devsById[ME]?.avatarDataUrl },
};

export const chatSource: ChatDataSource = {
  directory: () => wait(directory),
  thread: (threadKey) => wait([...(threads[threadKey] ?? [])]),
  post: (threadKey, text, replyTo) => {
    const m = msg(threadKey, ME, 0, text, replyTo ? { replyTo } : undefined);
    if (replyTo) (chatReplies[replyTo] ??= []).push(m);
    else (threads[threadKey] ??= []).push(m);
    return wait(m);
  },
  replies: (_threadKey, parentId) => wait([...(chatReplies[parentId] ?? [])]),
  react: (threadKey, messageId, emoji) => {
    const m = (threads[threadKey] ?? []).find((x) => x.id === messageId);
    if (!m) return wait([] as ChatReaction[]);
    const existing = (m.reactions ??= []).find((r) => r.emoji === emoji);
    if (existing && existing.mine) {
      existing.count -= 1;
      existing.mine = false;
      m.reactions = m.reactions.filter((r) => r.count > 0);
    } else if (existing) {
      existing.count += 1;
      existing.mine = true;
    } else {
      m.reactions.push({ emoji, count: 1, mine: true, userIds: [ME] });
    }
    return wait([...m.reactions]);
  },
  edit: (threadKey, messageId, text) => {
    const m = (threads[threadKey] ?? []).find((x) => x.id === messageId);
    if (m) {
      m.text = text;
      m.editedAt = iso(0);
    }
    return wait(m as ChatMessage);
  },
  remove: (threadKey, messageId) => {
    const m = (threads[threadKey] ?? []).find((x) => x.id === messageId);
    if (m) m.deletedAt = iso(0);
    return wait(m as ChatMessage);
  },
  markRead: () => undefined,
  typing: () => undefined,
  getMember: (memberId) => wait(devsById[memberId] ?? null),
  getTranscript: (_memberId, sessionId) =>
    wait(
      sessionId.endsWith('0')
        ? null
        : {
            omittedTurns: sessionId.endsWith('1') ? 12 : 0,
            turns: [
              {
                uuid: 't1',
                ts: iso(-90),
                role: 'user' as const,
                text: 'fix the login flow — the guard 403s on refresh',
              },
              {
                uuid: 't2',
                ts: iso(-88),
                role: 'assistant' as const,
                text: 'Found it. The refresh path skipped the org token swap:\n```ts\nif (!token) return refresh(identity);\n```\nTests green.',
              },
            ],
          },
    ),
  subscribe: (handlers) => {
    const t = setTimeout(() => {
      handlers.onReady?.();
      handlers.onPresence?.(['m2', 'm5']);
    }, 50);
    return () => clearTimeout(t);
  },
};

// ── climb ───────────────────────────────────────────────────────────────────

const TEAM_COLORS: Record<string, string> = {
  Platform: '#8ea6e6',
  Client: '#6fbf8f',
  '': '#9b9b9b',
};
export const teamColor = (group: string): string => TEAM_COLORS[group] ?? '#9b9b9b';

const TEAM_OF: Record<string, string> = { m1: 'Platform', m2: 'Client', m3: 'Client', m4: 'Platform', m5: 'Client' };

const STATUS_META: Record<DevSnapshot['status'], { label: string; color: string }> = {
  active: { label: 'Active', color: '#57a773' },
  idle: { label: 'Idle', color: '#f59e0b' },
  away: { label: 'Away', color: '#6b6b6b' },
};

export const climbMembers: ClimbMember[] = devs.map((d) => {
  const blocker = d.checkins.find((c) => c.type === 'blocker');
  return {
    id: d.id,
    name: d.name,
    avatarUrl: d.avatarDataUrl,
    team: TEAM_OF[d.id] ?? '',
    teamColor: teamColor(TEAM_OF[d.id] ?? ''),
    managerId: d.managerId,
    project: dominantProject(d.sessions),
    blocked: !!blocker,
    reason: blocker?.text,
    work: d.live?.text || d.sessions[0]?.title,
    statusLabel: d.live ? 'In session' : STATUS_META[d.status].label,
    statusColor: STATUS_META[d.status].color,
    quiet: d.status === 'idle',
    active: d.status === 'active',
    inSession: d.live != null,
    tokensToday: d.windows.today.tokens,
    costToday: d.windows.today.cost,
    now: d.live?.text ?? '',
    recent: recentSharedSessions(d.sessions),
  };
});

export const digest: ClimbDigest = {
  id: 'digest-week',
  orgId: 'org-1',
  windowFrom: iso(7 * D),
  windowTo: iso(0),
  windowLabel: 'This Week',
  headline: 'A shipping week: the lightbox and the digest cache both landed, and the one real blocker is server-side, not effort.',
  needs: [
    {
      kind: 'blocker',
      severity: 'high',
      ageHours: 20,
      text: 'Mira’s org-tree drag is stuck on a 409 conflict.',
      action: 'Pair her with Asha on the tree version header.',
      memberIds: ['m3'],
    },
    {
      kind: 'churn',
      severity: 'medium',
      ageHours: 46,
      text: 'The tray-flicker thread is accumulating spend without closing.',
      action: 'Ask Devika whether the debounce is the real fix.',
      memberIds: ['m5'],
    },
  ],
  items: devs.flatMap((d) =>
    reportFor(d, 'This Week').items.map((it) => ({ ...it, memberId: d.id, memberName: d.name })),
  ),
  spendByImpact: { high: 61.4, medium: 38.2, low: 12.6, churn: 9.8 },
  projects: [
    { name: 'ropeteam-api', costUsd: 34.1, memberIds: ['m1'], shipped: 2, trend: 'converging' },
    { name: 'ropeteam-ui', costUsd: 34.4, memberIds: ['m2', 'm5'], shipped: 2, trend: 'steady' },
    { name: 'ropeteam-web', costUsd: 33.7, memberIds: ['m2', 'm3'], shipped: 1, trend: 'churning' },
  ],
  coveredMemberIds: ['m1', 'm2', 'm3', 'm5'],
  model: 'claude-opus-4-6',
  source: 'device',
  generatedByUserId: 'm1',
  createdAt: iso(4 * H),
  insights: [
    {
      kind: 'aging-blocker',
      key: 'blk-m3-orgtree',
      severity: 'high',
      title: 'Org-tree drag blocked for a full day',
      detail: 'The 409 storm predates today’s check-in and the spend on it has flattened.',
      action: 'Put Asha on the tree version header with her.',
      memberIds: ['m3'],
      ageHours: 20,
    },
    {
      kind: 'unacknowledged-win',
      key: 'win-m2-lightbox',
      severity: 'medium',
      title: 'The lightbox fix shipped quietly',
      detail: 'Highest-impact item of the window and nobody has said so out loud.',
      action: 'Call it out in standup.',
      memberIds: ['m2'],
    },
  ],
  allClear: false,
};

export const climbSource: ClimbDataSource = {
  markInsightHandled: () => wait({}),
};
