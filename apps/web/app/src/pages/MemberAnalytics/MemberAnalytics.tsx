import React, { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, ListChecks, Radio, RefreshCw } from 'lucide-react';
import { getAnalyticsMember } from '@data/analyticsMembers';
import { useShowCost } from '@data/showCost';
import { useAppSelector } from '@store/store';
import { selectIsDemo } from '@store/slices/appMetaSlice';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import { UserAvatar } from '@components/UserAvatar';
import { LoadingState } from '@components/Feedback/LoadingState';
import { withAlpha } from '@services/theme';
import {
  ApiError,
  ropeteamApi,
  type ApiDevSnapshot,
  type ApiRopeUsageWindow,
} from '@services/api';
import {
  MemberAnalyticsPage,
  projectChannelKeyFor,
  type AnalyticsDataSource,
  type AnalyticsStoryResult,
  type MemberAnalyticsPageMeta,
} from '@ropeteam/ui';
import { loadActiveOrg } from '@services/authStorage';
import '@ropeteam/ui/styles/analytics.css';

/**
 * One member's analytics. The page itself — sections, windows, cards, charts —
 * is the shared MemberAnalyticsPage from @ropeteam/ui (the desktop app renders
 * the same one); this file keeps the web-only chrome (breadcrumb, identity
 * header, provenance badge) and the adapter that maps the shared page's
 * DataSource onto the HTTP client.
 *
 * Real data only: if a person's app hasn't synced, the page says "no signal
 * yet" rather than inventing numbers. Demo mode is the one exception, below.
 */

const GREEN = 'var(--success, #57a773)';
const AMBER = '#E0A83E';

/* ------------------------------------------------------------------ sample --
 * Demo mode only. Until a member's desktop app syncs, the page shows sample
 * data so the shape is illustrative rather than a dead-ending empty page —
 * deterministic per member id, badged "Sample data" so nobody mistakes it for
 * the real feed. In real mode this fallback never fires: someone who hasn't
 * synced yet gets an honest "hasn't synced" state instead of fabricated
 * numbers (same principle the /ropeteam raw feed already follows).
 * ---------------------------------------------------------------------------- */

/** Deterministic pseudo-random in [0,1) from an id + salt — stable across reloads. */
const rnd = (seed: string, i: number) => {
  const s = `${seed}:${i}`;
  let h = 2166136261;
  for (let k = 0; k < s.length; k++) {
    h ^= s.charCodeAt(k);
    h = Math.imul(h, 16777619);
  }
  const x = Math.sin(h) * 43758.5453;
  return x - Math.floor(x);
};

const SAMPLE_PROJECTS = ['web-app', 'design-tokens', 'connect', 'agent-service', 'ropeteam'];
const SAMPLE_TASKS = [
  'Fix OTP rate limiter',
  'Digest endpoint tests',
  'Onboarding wizard copy',
  'Roster table pagination',
  'Cosmos query tuning',
  'Design tokens pass',
  'Webhook flakiness on staging',
  'Twin voice-call overlay',
  'Auth guard hardening',
  'Search-bar wiring',
];
const SAMPLE_STAGES = ['asking', 'delegating', 'orchestrating', 'verifying'] as const;
/** Display names the desktop app's pricing table uses. */
const SAMPLE_MODELS = ['Opus 4.8', 'Sonnet 5', 'Haiku 4.5'];

const sampleSnapshot = (id: string, name: string): ApiDevSnapshot => {
  const r = (i: number) => rnd(id, i);
  const scale = 0.55 + r(1) * 1.5;
  const now = Date.now();

  const win = (mult: number, i: number): ApiRopeUsageWindow => {
    const cost = Math.round(mult * (5 + r(i) * 20) * scale * 100) / 100;
    const tokens = Math.round(cost * (850_000 + r(i + 50) * 500_000));
    const prompts = Math.round(mult * (7 + r(i + 90) * 16));
    // Roughly matches real-world proportions (mostly output + cache read).
    const inputTokens = Math.round(tokens * 0.18);
    const outputTokens = Math.round(tokens * 0.52);
    const cacheWriteTokens = Math.round(tokens * 0.1);
    const cacheReadTokens = Math.max(0, tokens - inputTokens - outputTokens - cacheWriteTokens);
    const models = SAMPLE_MODELS.map((name, mi) => {
      const mCost = Math.round(cost * (0.15 + r(i * 30 + mi) * 0.55) * 100) / 100;
      return {
        name,
        cost: mCost,
        tokens: Math.round(mCost * (700_000 + r(950 + i * 10 + mi) * 700_000)),
        requests: Math.round(2 + r(970 + i * 10 + mi) * 10 * mult),
      };
    }).sort((a, b) => b.cost - a.cost);
    const projects = SAMPLE_PROJECTS.map((name, pi) => {
      const pCost = Math.round(cost * (0.1 + r(i * 40 + pi) * 0.4) * 100) / 100;
      const pTokens = Math.round(pCost * (700_000 + r(i * 40 + pi + 5) * 500_000));
      return {
        name,
        cost: pCost,
        tokens: pTokens,
        requests: Math.round(1 + r(i * 40 + pi + 9) * 8 * mult),
        inputTokens: Math.round(pTokens * 0.18),
        outputTokens: Math.round(pTokens * 0.52),
        cacheWriteTokens: Math.round(pTokens * 0.1),
        cacheReadTokens: Math.round(pTokens * 0.2),
      };
    }).sort((a, b) => b.cost - a.cost);
    return {
      cost,
      tokens,
      prompts,
      requests: Math.round(prompts * (1.2 + r(i + 120) * 0.9)),
      words: Math.round(tokens / 1.35),
      inputTokens,
      outputTokens,
      cacheWriteTokens,
      cacheReadTokens,
      models,
      projects,
    };
  };

  const sessions = Array.from({ length: 5 }, (_, i) => {
    const project = SAMPLE_PROJECTS[Math.floor(r(300 + i) * SAMPLE_PROJECTS.length)];
    const subTasks = Array.from({ length: 2 + Math.floor(r(400 + i) * 3) }, (_, j) => ({
      summary: SAMPLE_TASKS[Math.floor(r(500 + i * 7 + j) * SAMPLE_TASKS.length)],
      costUsd: Math.round((2 + r(600 + i * 7 + j) * 25) * scale * 100) / 100,
      resolved: r(700 + i * 7 + j) < 0.65,
    }));
    const costUsd = Math.round(subTasks.reduce((s, t) => s + t.costUsd, 0) * 100) / 100;
    const done = subTasks.filter((t) => t.resolved).length;
    return {
      sessionId: `${id}-s${i}`,
      title: subTasks[0]?.summary,
      description: `Worked in ${project} — ${done}/${subTasks.length} sub-tasks closed, ${
        done === subTasks.length ? 'landed cleanly' : 'still circling on one'
      }.`,
      project,
      startedAt: new Date(now - (i + 1) * 86_400_000).toISOString(),
      tokens: { total: Math.round(costUsd * 1_000_000) },
      costUsd,
      private: false,
      subTasks,
    };
  });

  const mixRaw = [1, 2, 3, 4].map((k) => 10 + r(800 + k) * 40);
  const mixTotal = mixRaw.reduce((a, b) => a + b, 0);
  const mix = mixRaw.map((v) => Math.round((v / mixTotal) * 100));

  // Cost/tokens by Claude model — mirrors what the desktop app prices locally.
  const models = SAMPLE_MODELS.map((name, i) => {
    const cost = Math.round((3 + r(900 + i) * 30) * scale * 100) / 100;
    return {
      name,
      cost,
      tokens: Math.round(cost * (700_000 + r(950 + i) * 700_000)),
      requests: Math.round(10 + r(970 + i) * 60),
    };
  }).sort((a, b) => b.cost - a.cost);

  return {
    id,
    name,
    role: 'engineer',
    initials:
      name
        .split(/\s+/)
        .map((p) => p[0])
        .slice(0, 2)
        .join('')
        .toUpperCase() || 'M',
    status: r(9) < 0.75 ? 'active' : 'idle',
    lastActivity: new Date(now - Math.round(r(10) * 5 * 3_600_000)).toISOString(),
    windows: {
      today: win(1, 2),
      yesterday: win(1.15, 3),
      week: win(5.5, 4),
      month: win(21, 5),
      // Calendar twins run smaller than the rolling spans they mirror: a
      // Monday-to-now week covers less ground than a trailing 7 days, and the
      // gap is widest early in the week. Deliberately distinct values so demo
      // mode would surface a regression that read the wrong key.
      weekCalendar: win(2.4, 11),
      monthCalendar: win(12, 12),
      quarter: win(58, 6),
      year: win(230, 7),
      all: win(340, 8),
    },
    live: null,
    lastShot: null,
    trail: Array.from({ length: 14 }, (_, i) => {
      const tok = Math.round((1.8 + r(200 + i) * 8) * 1e6 * scale);
      return {
        t: new Date(now - (13 - i) * 86_400_000).toISOString(),
        tok,
        cost: Math.round((tok / 900_000) * 100) / 100,
        words: Math.round(tok / 1.35),
      };
    }),
    // Reaches back ~14 months so the Quarter/Year/All-Time charts have
    // something real (bounded) to show, same as the daily trail would.
    dailyTrail: Array.from({ length: 420 }, (_, i) => {
      const tok = Math.round((0.6 + r(600 + i) * 4) * 1e6 * scale);
      return {
        t: new Date(now - (419 - i) * 86_400_000).toISOString(),
        tok,
        cost: Math.round((tok / 900_000) * 100) / 100,
        words: Math.round(tok / 1.35),
      };
    }),
    sessions,
    models,
    checkins: [],
    signals: {
      promptMix: { framing: mix[0], spec: mix[1], verification: mix[2], retry: mix[3] },
      leverageRatio: Math.round((1.4 + r(11) * 4) * 100) / 100,
      closureRate: Math.round((0.42 + r(12) * 0.5) * 100) / 100,
      anchorAdoption: Math.round((0.2 + r(13) * 0.6) * 100) / 100,
      climbStage: SAMPLE_STAGES[Math.floor(r(14) * SAMPLE_STAGES.length)],
    },
  } as ApiDevSnapshot;
};

export const MemberAnalytics: React.FC = () => {
  // Route is /analytics/:memberId (the Analytics card grid links here). Ids join
  // the org hierarchy, so `getAnalyticsMember` gives the name; a real (synced)
  // member id won't be in that sample org, so router state is the fallback.
  const { memberId = '' } = useParams<{ memberId: string }>();
  const userId = memberId;
  const navigate = useNavigate();
  const location = useLocation();
  const orgMember = getAnalyticsMember(memberId);
  const navState = location.state as { name?: string; team?: string } | null;
  const passedName = orgMember?.name ?? navState?.name ?? undefined;
  // Teams passes the team it navigated from, so the back link can name where it goes.
  const fromTeam = Boolean(navState?.team);
  const isDemo = useAppSelector(selectIsDemo);
  // Dollars are opt-in and off by default; tokens carry every surface that used
  // to lead with spend.
  const showCost = useShowCost();
  // Correcting a score and prepping a 1:1 are management actions — a member
  // viewing their own page gets the report, not the controls.
  const isAdmin = useAppSelector(selectIsAdmin);
  const currentUserId = useAppSelector(selectCurrentUser)?.id;
  const [isSample, setIsSample] = useState(false);
  const [meta, setMeta] = useState<MemberAnalyticsPageMeta | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [activitiesOpen, setActivitiesOpen] = useState(false);

  const dataSource = useMemo<AnalyticsDataSource>(() => {
    const fallback = (id: string): ApiDevSnapshot | null => {
      if (isDemo) {
        setIsSample(true);
        return sampleSnapshot(id, passedName ?? 'Member');
      }
      // Real mode: no fabricated numbers — an honest "hasn't synced" state.
      setIsSample(false);
      return null;
    };
    return {
      getMember: (id) =>
        ropeteamApi
          .member(id)
          .then((s) => {
            // Real numbers only when their app has actually synced something.
            const synced = Boolean(
              s && ((s.trail?.length ?? 0) > 0 || (s.sessions?.length ?? 0) > 0),
            );
            if (synced) {
              setIsSample(false);
              return s;
            }
            return fallback(id);
          })
          .catch(() => fallback(id)),
      // The pool behind the chart reference lines. The snapshot endpoint is
      // scoped server-side to exactly what this viewer may see; a viewer
      // without team scope gets the page with no lines rather than an error.
      getTeam: () =>
        ropeteamApi
          .snapshot()
          .then((s) => Object.values(s.team ?? {}))
          .catch(() => []),
      getReport: (req) =>
        ropeteamApi
          .report({
            memberId: req.memberId,
            ...(req.from ? { from: req.from } : {}),
            window: req.window,
            ...(req.date ? { date: req.date } : {}),
          })
          .catch((e: unknown) => {
            throw new Error(
              e instanceof ApiError && e.status === 403
                ? 'You don’t have access to this member’s report.'
                : 'Couldn’t load this report right now.',
            );
          }),
      getStory: (req) =>
        ropeteamApi
          .story({
            memberId: req.memberId,
            ...(req.from ? { from: req.from } : {}),
            window: req.window,
            refresh: req.refresh,
          })
          .then((res): AnalyticsStoryResult => {
            const narrative = res?.narrative?.trim();
            if (!narrative) return { kind: 'empty' };
            return { kind: 'done', narrative, createdAt: res.createdAt };
          })
          .catch((e: unknown): AnalyticsStoryResult => {
            const httpStatus = e instanceof ApiError ? e.status : 0;
            const message = e instanceof Error ? e.message : '';
            // 422 is the API's "nothing to show" — either no story has been
            // pushed for this window yet, or it holds too little to summarise.
            if (httpStatus === 422) {
              return /not enough activity/i.test(message) ? { kind: 'insufficient' } : { kind: 'empty' };
            }
            return {
              kind: 'error',
              message:
                httpStatus === 403
                  ? 'You don’t have access to this member’s progress story.'
                  : httpStatus === 503
                    ? 'Progress stories aren’t available right now — try again shortly.'
                    : 'Couldn’t load the progress story.',
            };
          }),
      getPrep: (req) =>
        ropeteamApi.oneOnOne({
          memberId: req.memberId,
          ...(req.from ? { from: req.from } : {}),
          window: req.window,
        }),
      adjustItem: (req) =>
        ropeteamApi
          .adjustItem({ memberId: req.memberId, itemTitle: req.itemTitle, impact: req.impact })
          .then(() => undefined),
      getTranscriptViews: () => ropeteamApi.transcriptViews().catch(() => null),
    };
  }, [isDemo, passedName]);

  const snap = meta?.member ?? null;
  const loading = meta?.loading ?? true;
  const lastRefreshedAt = meta?.lastRefreshedAt ?? null;
  // The roster (or nav-state) name wins — the snapshot's copy can be stale.
  const memberName = passedName ?? snap?.name;
  // First load only — refreshes and member switches inside the shared page
  // keep whatever is already on screen.
  const booting = !meta || (loading && !snap);

  return (
    <div className="flex flex-col gap-6">
      {booting ? (
        <LoadingState label="Loading their analytics…" />
      ) : (
        <div className="flex flex-col gap-3">
          {/* Came from a card on the Analytics grid, or from a graph/drawer button */}
          {orgMember ? (
            <Link
              to="/analytics"
              className="flex w-fit items-center gap-1.5 n-label-medium text-text-secondary transition-colors hover:text-text-primary"
            >
              <ChevronLeft size={14} /> Back to Analytics
            </Link>
          ) : (
            <button
              type="button"
              // navigate(-1) rather than a /teams link: it keeps whichever team was
              // selected there, which a fresh route load would drop.
              onClick={() => navigate(-1)}
              className="flex w-fit items-center gap-1.5 n-label-medium text-text-secondary transition-colors hover:text-text-primary"
            >
              <ChevronLeft size={14} /> {fromTeam ? 'Back to Team' : 'Back'}
            </button>
          )}
          <div className="flex flex-wrap items-center gap-4">
            <UserAvatar name={memberName ?? '—'} avatarUrl={snap?.avatarDataUrl} size={56} />
            <div>
              <p className="eyebrow">Analytics</p>
              <h1 className="mt-1.5 h-title text-text-primary">
                {memberName ?? 'Member'}
                {snap?.role ? <span className="n-p2 text-text-muted"> · {snap.role}</span> : null}
              </h1>
              <p className="n-p3 mt-0.5 text-text-secondary">
                Human input &amp; AI output, over time — from their Ropeteam data.
              </p>
            </div>

            {/* Honest provenance: real once their device syncs, sample only in demo mode */}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 n-label-medium"
                style={
                  isSample
                    ? { borderColor: withAlpha(AMBER, 0.4), background: withAlpha(AMBER, 0.12), color: AMBER }
                    : snap
                      ? { borderColor: withAlpha(GREEN, 0.4), background: withAlpha(GREEN, 0.12), color: GREEN }
                      : {
                          borderColor: 'rgba(255,255,255,.15)',
                          background: 'rgba(255,255,255,.05)',
                          color: 'var(--text-secondary, #9b9b9b)',
                        }
                }
              >
                <Radio size={12} />
                {isSample ? 'Sample data' : snap ? 'Live' : 'No activity yet'}
                {lastRefreshedAt && ` · ${new Date(lastRefreshedAt).toLocaleTimeString()}`}
              </span>
              {/* Gated on the member having ANY sessions, not on the selected
                  window holding some: on a Monday "This Week" is empty for almost
                  everyone, and the button vanishing reads as a missing feature.
                  The dialog has its own empty-window copy. */}
              {meta?.hasSessions && (
                <button
                  type="button"
                  onClick={() => setActivitiesOpen(true)}
                  className="flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 n-label-medium text-text-secondary transition-colors hover:bg-white/[0.09] hover:text-text-primary"
                >
                  <ListChecks size={13} /> Activities
                </button>
              )}
              <button
                type="button"
                onClick={() => setRefreshKey((k) => k + 1)}
                disabled={loading}
                title="Refresh now"
                aria-label="Refresh now"
                className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-text-secondary transition-colors hover:text-text-primary disabled:opacity-50"
              >
                <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} />
              </button>
            </div>
          </div>
        </div>
      )}

      <div className={booting ? 'hidden' : 'contents'}>
        <MemberAnalyticsPage
          memberId={userId}
          dataSource={dataSource}
          showCost={showCost}
          memberName={memberName}
          canAdjust={isAdmin}
          showPrep={isAdmin && userId !== currentUserId}
          showWhoViewed={userId === currentUserId}
          // There is no real report, prep or story for a fabricated member.
          showGenerated={!isSample}
          refreshKey={refreshKey}
          activitiesOpen={activitiesOpen}
          onActivitiesOpenChange={setActivitiesOpen}
          onMeta={setMeta}
          onOpenProjectDocs={(project) => {
            const orgId = loadActiveOrg()?.orgId;
            if (!orgId || isSample) return;
            // Project names are manifest-derived, so the lowercased name is the
            // canonical room key for anything synced under it.
            const key = projectChannelKeyFor(orgId, project.trim().toLowerCase());
            navigate(`/chat/${encodeURIComponent(key)}?tab=docs`);
          }}
        />
      </div>
    </div>
  );
};

export default MemberAnalytics;
