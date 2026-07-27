import React, { useEffect, useMemo, useState } from 'react';
import { NavLink, Navigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import {
  RefreshCw,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Radio,
  AlertTriangle,
  ArrowRight,
} from 'lucide-react';
import {
  ropeteamApi,
  ApiError,
  type ApiTeamSnapshot,
  type ApiDevSnapshot,
  type RopeClimbStage,
  type RopeDevStatus,
} from '@services/api';
import { useAppSelector } from '@store/store';
import { selectIsAdmin } from '@store/slices/userSlice';
import { MemberDrawer, devToDrawerMember } from '@components/Teams/MemberDrawer';
import { belayAlerts, closurePct, isResolvedBlocker, type BelayAlert } from '@data/ropeteamDerive';
import { fmtTokens, fmtLeverage } from '@data/format';
import Digest from '@pages/Digest';
import { CheckinTypeBadge } from '@components/Dashboard';

/**
 * Raw Ropeteam data — everything GET /api/ropeteam/snapshot returns, laid out
 * plainly for inspection. Deliberately separate from the Overview page (which
 * still shows sample data): this is the real feed, unfiltered, one card per
 * member. Signals may legitimately be empty until a person's desktop app
 * computes them — shown as "no signal yet", never hidden or faked.
 */

/** Reads a theme CSS var at runtime — inline styles/SVG props are plain JS
 *  values and can't reference Tailwind utility classes, so this is how they
 *  stay token-backed (module load happens client-side, so the DOM exists). */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

const STATUS_DOT: Record<RopeDevStatus, string> = {
  // Distinct enough from --color-success (#10b981) that the audit left it as-is.
  active: '#22c55e',
  idle: cssVar('--color-accent-amber', '#f59e0b'),
  away: cssVar('--color-text-muted', '#666666'),
};

const fmtUsd = (n: number): string => `$${n.toFixed(2)}`;

const timeAgo = (iso: string | null): string => {
  if (!iso) return 'never';
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.round(ms / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};

const CLIMB_STAGES: RopeClimbStage[] = ['asking', 'delegating', 'orchestrating', 'verifying'];
const CLIMB_HEIGHTS: Record<RopeClimbStage, number> = {
  asking: 18,
  delegating: 32,
  orchestrating: 46,
  verifying: 60,
};

/** Growth along the judgment curve — asking → delegating → orchestrating →
 * verifying — a state, never a score against anyone else. */
const ClimbCurve: React.FC<{ current?: RopeClimbStage }> = ({ current }) => (
  <div className="flex h-[68px] items-end gap-2">
    {CLIMB_STAGES.map((stage) => {
      const on = current === stage;
      return (
        <div key={stage} className="flex flex-1 flex-col items-center justify-end gap-1">
          <div
            className="w-full rounded-t-[3px] transition-all"
            style={{
              height: CLIMB_HEIGHTS[stage],
              background: on ? cssVar('--color-primary', '#4E6BFF') : 'rgba(255,255,255,0.12)',
              boxShadow: on ? '0 0 12px rgba(221,82,203,0.45)' : 'none',
            }}
          />
          <span
            className={`n-label-regular ${on ? 'font-semibold text-text-primary' : 'text-text-muted'}`}
            style={on ? { color: cssVar('--color-primary', '#4E6BFF') } : undefined}
          >
            {stage}
          </span>
        </div>
      );
    })}
  </div>
);

const WindowStat: React.FC<{ label: string; win: ApiDevSnapshot['windows']['today'] }> = ({
  label,
  win,
}) => (
  <div className="flex flex-col gap-0.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-3 py-2">
    <span className="n-label-regular text-text-muted">{label}</span>
    <span className="n-p3-medium text-text-primary">{fmtUsd(win.cost)}</span>
    <span className="n-label-regular text-text-dim">{fmtTokens(win.tokens)} tok · {win.prompts} prompts</span>
  </div>
);

const MemberCard: React.FC<{ dev: ApiDevSnapshot; onOpenDrawer: (dev: ApiDevSnapshot) => void }> = ({
  dev,
  onOpenDrawer,
}) => {
  // Expanded by default — this is a raw-data inspection page, not a dense
  // roster list; the collapsed row alone ("only tokens?") hid everything
  // else (check-ins, signals, windows) behind an easy-to-miss click.
  const [open, setOpen] = useState(true);
  const hasSignal =
    dev.signals && (Object.keys(dev.signals).length > 0 || dev.signals.divergenceFlag !== undefined);

  return (
    <div className="rounded-2xl border border-white/10 bg-white/5 p-4 md:p-5">
      <div className="flex w-full items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onOpenDrawer(dev)}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 n-p3-medium text-text-primary">
            {dev.initials}
          </span>
          <div className="flex flex-col">
            <span className="flex items-center gap-2 n-p3-medium text-text-primary">
              {dev.name}
              <span
                className="h-2 w-2 rounded-full"
                style={{ background: STATUS_DOT[dev.status] }}
                title={dev.status}
              />
              {dev.signals.divergenceFlag && (
                <AlertTriangle size={13} className="text-error" />
              )}
            </span>
            <span className="n-label-regular text-text-muted">
              {dev.role} · {dev.status} · last active {timeAgo(dev.lastActivity)}
            </span>
          </div>
        </button>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label={open ? 'Collapse' : 'Expand'}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary"
        >
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </button>
      </div>

      {open && (
        <div className="mt-4 flex flex-col gap-4 border-t border-white/[0.06] pt-4">
          {/* Live sitting */}
          {dev.live && (
            <div className="flex items-start gap-2 rounded-xl border border-primary-border bg-primary-bg px-3 py-2.5">
              <Radio size={14} className="mt-0.5 shrink-0 text-primary-light" />
              <div className="flex flex-col gap-0.5">
                <span className="n-label-medium text-primary-light">Live · {dev.live.project}</span>
                <span className="n-p3 text-text-secondary">{dev.live.text}</span>
              </div>
            </div>
          )}

          {/* Windows */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <WindowStat label="Today" win={dev.windows.today} />
            <WindowStat label="Yesterday" win={dev.windows.yesterday} />
            <WindowStat label="This week" win={dev.windows.week} />
            <WindowStat label="This month" win={dev.windows.month} />
          </div>

          {/* Signals */}
          <div className="flex flex-col gap-2">
            <h4 className="n-label-semibold uppercase tracking-wide text-text-muted">Signals</h4>
            {!hasSignal ? (
              <p className="n-label-regular text-text-dim">
                No signal yet — computed on the member's own laptop, not synced yet.
              </p>
            ) : (
              <>
                {dev.signals.climbStage && <ClimbCurve current={dev.signals.climbStage} />}
                <div className="flex flex-wrap gap-2">
                {typeof dev.signals.closureRate === 'number' && (
                  <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 n-label-regular text-text-secondary">
                    closure: {closurePct(dev)}%
                  </span>
                )}
                {typeof dev.signals.leverageRatio === 'number' && (
                  <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 n-label-regular text-text-secondary">
                    leverage: {fmtLeverage(dev.signals.leverageRatio)}
                  </span>
                )}
                {typeof dev.signals.anchorAdoption === 'number' && (
                  <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 n-label-regular text-text-secondary">
                    anchor adoption: {dev.signals.anchorAdoption}
                  </span>
                )}
                {dev.signals.divergenceFlag && (
                  <span className="rounded-full border border-error-border bg-error-bg px-2.5 py-1 n-label-regular text-error">
                    stuck flag
                  </span>
                )}
                </div>
              </>
            )}
          </div>

          {/* Check-ins */}
          <div className="flex flex-col gap-2">
            <h4 className="n-label-semibold uppercase tracking-wide text-text-muted">
              Check-ins ({dev.checkins.length})
            </h4>
            {dev.checkins.length === 0 ? (
              <p className="n-label-regular text-text-dim">No check-ins yet.</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {dev.checkins.map((c, i) => (
                  <div key={i} className="flex items-center gap-2 n-p3 text-text-secondary">
                    <CheckinTypeBadge type={c.type} resolved={isResolvedBlocker(dev, c)} />
                    <span className="truncate">{c.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * The raw feed itself. `embedded` = rendered as a tab inside the Ropeteam page,
 * which owns the page header — so the title block goes, but the Refresh action
 * stays (it's the only way to re-pull the snapshot).
 */
export const RopeteamFeed: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const [snapshot, setSnapshot] = useState<ApiTeamSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDev, setSelectedDev] = useState<ApiDevSnapshot | null>(null);

  const load = () => {
    setLoading(true);
    ropeteamApi
      .snapshot()
      .then((s) => {
        setSnapshot(s);
        setError(null);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load Ropeteam data'))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const alerts = useMemo(() => (snapshot ? belayAlerts(snapshot) : []), [snapshot]);
  const flaggedIds = useMemo(() => new Set(alerts.map((a) => a.dev.id)), [alerts]);

  // Flagged people float to the top — the count alone isn't enough if you
  // still have to scroll/expand every card to find out who they are.
  const members = useMemo(() => {
    const all = snapshot ? Object.values(snapshot.team) : [];
    return [...all].sort((a, b) => Number(flaggedIds.has(b.id)) - Number(flaggedIds.has(a.id)));
  }, [snapshot, flaggedIds]);

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        {/* Copy follows develop's: sessions are no longer displayed here
            (feature/ropeteam-hide-sessions), so it no longer claims they are. */}
        {embedded ? (
          <p className="n-p3 text-text-secondary">
            Every check-in and signal your team's devices have reported — exactly as
            sent, never filtered. Raw transcripts and prompt text never leave a member's machine.
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="eyebrow">Ropeteam · raw feed</p>
            <h1 className="h-title text-text-primary">
              The <span className="gradient-word">real</span> data.
            </h1>
            <p className="n-p2 mt-1 text-text-secondary">
              Every check-in and signal your team's devices have reported — exactly as
              sent, never filtered. Titles and summaries only, never raw prompt text — check-in
              calls are the one exception, recorded in full so you can revisit them.
            </p>
          </div>
        )}
        <button
          type="button"
          onClick={load}
          className="n-btn n-btn-text n-btn-secondary shrink-0"
          disabled={loading}
        >
          <RefreshCw size={15} className={`mr-2 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-error-border bg-error-bg px-4 py-3 n-p3 text-error">
          {error}
        </div>
      )}

      {/* Rollup */}
      {snapshot && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
          <Stat label="Members" value={String(snapshot.rollup.memberCount)} />
          <Stat label="Active now" value={String(snapshot.rollup.activeNow)} tone="success" />
          <Stat label="Idle" value={String(snapshot.rollup.idle)} />
          <Stat label="Away" value={String(snapshot.rollup.away)} />
          <Stat label="Tokens today" value={fmtTokens(snapshot.rollup.today.tokens)} />
          <Stat label="Needs a belay" value={String(alerts.length)} tone={alerts.length > 0 ? 'error' : undefined} />
        </div>
      )}
      {snapshot && (
        <p className="n-label-regular text-text-dim">
          protocol {snapshot.protocol} · generated {new Date(snapshot.generatedAt).toLocaleString()}
        </p>
      )}

      {/* Needs a belay — real divergence flags + self-reported blockers, paired
          with a suggested anchor when a teammate's signals nominate one. */}
      {alerts.length > 0 && (
        <div className="flex flex-col gap-2">
          {alerts.map((alert) => (
            <BelayAlertCard key={alert.dev.id} alert={alert} />
          ))}
        </div>
      )}

      {/* Anchors */}
      <div className="flex flex-col gap-2">
        <h2 className="n-h4 text-text-primary">Anchors ({snapshot?.anchors.length ?? 0})</h2>
        {!snapshot || snapshot.anchors.length === 0 ? (
          <p className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-4 n-p3 text-text-muted">
            No anchors nominated yet.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {snapshot.anchors.map((a) => (
              <div key={a.sessionId} className="rounded-xl border border-white/10 bg-white/5 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="n-p3-medium text-text-primary">{a.title}</span>
                  <span className="n-label-regular text-text-muted">{fmtUsd(a.costUsd)}</span>
                </div>
                <p className="mt-1 n-p3 text-text-secondary">{a.structure}</p>
                <p className="mt-1 n-label-regular text-text-dim">
                  {a.project} · adopted by {a.adoptedBy.length}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Members */}
      <div className="flex flex-col gap-2">
        <h2 className="n-h4 text-text-primary">Members ({members.length})</h2>
        {loading && !snapshot ? (
          <p className="n-p3 text-text-muted">Loading…</p>
        ) : members.length === 0 ? (
          <p className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-8 text-center n-p3 text-text-muted">
            Nobody's laptop has synced to Ropeteam yet.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {members.map((dev) => (
              <MemberCard key={dev.id} dev={dev} onOpenDrawer={setSelectedDev} />
            ))}
          </div>
        )}
      </div>

      <MemberDrawer
        member={selectedDev ? devToDrawerMember(selectedDev) : null}
        onClose={() => setSelectedDev(null)}
      />
    </div>
  );
};

const Stat: React.FC<{ label: string; value: string; tone?: 'success' | 'error' }> = ({
  label,
  value,
  tone,
}) => (
  <div className="flex flex-col gap-1 rounded-2xl border border-white/10 bg-white/5 p-4">
    <span
      className={`n-h2 ${tone === 'success' ? 'text-success' : tone === 'error' ? 'text-error' : 'text-text-primary'}`}
    >
      {value}
    </span>
    <span className="n-label-medium text-text-muted">{label}</span>
  </div>
);

/** One flagged person, with a suggested anchor if a teammate's own signals
 * nominate one. Purely informational — nothing here resolves or dismisses
 * the flag, since it's computed from real activity, not something an admin
 * can just mark done. */
const BelayAlertCard: React.FC<{ alert: BelayAlert }> = ({ alert }) => {
  const { dev, blocker, anchor } = alert;
  const first = (n: string) => n.split(' ')[0];
  return (
    <div
      className="rounded-2xl border p-5 md:p-6"
      style={{ background: 'rgba(236,107,78,0.08)', borderColor: 'rgba(236,107,78,0.3)' }}
    >
      <div className="flex items-center gap-2.5 n-p3-medium text-error">
        <AlertTriangle size={16} />
        Belay · {dev.name} {blocker ? 'flagged a blocker' : 'is diverging'}
      </div>
      <p className="mt-2 n-p3 text-text-secondary">
        {blocker ? blocker.text : 'Tokens climbing while closure stays flat.'}
      </p>
      {anchor ? (
        <p className="mt-2 flex items-center gap-1.5 n-p3-medium text-text-primary">
          <ArrowRight size={14} className="text-primary-light" />
          {first(anchor.helper.name)} may be able to help — {anchor.reason}
        </p>
      ) : (
        <p className="mt-2 n-label-regular text-text-muted">
          No matching anchor yet — reach out privately, never public.
        </p>
      )}
    </div>
  );
};

/* ================================================================ page ===== */

type RopeTab = 'digest' | 'feed';

/**
 * Ropeteam — the team's check-ins at two levels, as tabs.
 *
 *  • Digest — the same check-ins summarized, blockers surfaced. (Was its own page.)
 *  • Raw feed — every field the snapshot returns, unfiltered.
 *
 * They were separate rail entries but they're one subject at two levels of
 * processing: read the digest, then drop into the raw feed to see what it's
 * based on — which is the obvious next question, and used to mean leaving the page.
 *
 * ADMINS ONLY for the Digest tab, and that's enforced by the server, not a
 * preference: twin.service#buildDigest throws ForbiddenException for anyone who
 * isn't a platform admin. So a manager (who can reach this page — it's
 * requireStaff) sees the raw feed alone, with no tab bar and no broken tab.
 */
export const Ropeteam: React.FC = () => {
  const { tab } = useParams<{ tab?: string }>();
  const isAdmin = useAppSelector(selectIsAdmin);

  // A non-admin has exactly one tab, so don't render a tab bar at all — and
  // never route them to /ropeteam/digest, which the API would 403.
  if (!isAdmin) {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <p className="eyebrow">Ropeteam · raw feed</p>
          <h1 className="h-title text-text-primary">
            The <span className="gradient-word">real</span> data.
          </h1>
        </div>
        <RopeteamFeed embedded />
      </div>
    );
  }

  // Raw feed is the default — it's what this page has always been, and it's the
  // one tab everyone (admin or manager) can see. Digest is the extra.
  if (tab && tab !== 'digest' && tab !== 'feed') return <Navigate to="/ropeteam/feed" replace />;
  const active: RopeTab = tab === 'digest' ? 'digest' : 'feed';

  const TABS: { key: RopeTab; label: string; icon: typeof Radio }[] = [
    { key: 'feed', label: 'Raw feed', icon: Radio },
    { key: 'digest', label: 'Digest', icon: ClipboardList },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <p className="eyebrow">Ropeteam</p>
        <h1 className="h-title text-text-primary">
          What the team <span className="gradient-word">said</span>.
        </h1>
        <p className="n-p2 mt-1 text-text-secondary">
          <span className="text-text-primary">Digest</span> is today's check-ins, summarized with
          blockers surfaced. <span className="text-text-primary">Raw feed</span> is everything the
          snapshot returns, unfiltered — what the digest is built from.
        </p>
      </div>

      {/* Tabs — the URL is the source of truth, so these are links, not buttons */}
      <div
        role="tablist"
        aria-label="Ropeteam"
        className="flex w-fit items-center gap-1 rounded-2xl border border-white/10 bg-white/5 p-1"
      >
        {TABS.map(({ key, label, icon: Icon }) => (
          <NavLink
            key={key}
            to={`/ropeteam/${key}`}
            role="tab"
            aria-selected={active === key}
            className={clsx(
              'inline-flex items-center gap-2 rounded-xl px-4 py-2 n-p3-medium transition-colors',
              active === key
                ? 'bg-primary-bg text-primary-light'
                : 'text-text-secondary hover:bg-white/5 hover:text-text-primary',
            )}
          >
            <Icon size={15} />
            {label}
          </NavLink>
        ))}
      </div>

      {active === 'digest' ? <Digest embedded /> : <RopeteamFeed embedded />}
    </div>
  );
};

export default Ropeteam;
