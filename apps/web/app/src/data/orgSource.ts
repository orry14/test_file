/**
 * The seam between the org views (Overview, Analytics) and where their people
 * come from.
 *
 *   demo  → @data/orgHierarchy + buildMembers()  — invented people, invented tree
 *   real  → the API roster, teams, and Ropeteam telemetry — real people only
 *
 * Why this file exists: those pages used to render the demo fixture in BOTH
 * modes. Roughly fifty invented people (Dana Okoye, "FILLER_NAMES", six teams
 * that don't exist) were shown on top of the real backend, indistinguishable
 * from real data, for months. The fixture is fine — being unable to tell it
 * apart from production was not. Real mode now reads real rows or shows nothing.
 *
 * Two rules hold on the real path, and they are the whole point:
 *
 *   1. Nothing is invented. Every node is a user row; every number is telemetry
 *      the desktop app actually reported. A person with no device reports zero,
 *      not a plausible-looking figure.
 *   2. Unknown is rendered as unknown. Reporting lines come from `managerId` and
 *      from nowhere else — never inferred from `role` (admins are an access
 *      grant, not a rung — several interns are admins) nor from the `-int` email
 *      tag (an employment type, not a reporting line). Someone with no manager
 *      set surfaces as Unassigned, visibly, so the gap can be filled. Guessing a
 *      parent is how the fake tree got there in the first place.
 */
import { useEffect, useMemo, useState } from 'react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectIsDemo, selectDataMode } from '@store/slices/appMetaSlice';
import {
  fetchRoster,
  fetchTeams,
  selectRoster,
  selectRosterStatus,
  selectTeams,
} from '@store/slices/teamsSlice';
import { NODES, ROOT_ID, type OrgNode } from '@data/orgHierarchy';
import { buildMembers, type Member } from '@components/Dashboard/TeamOverviewGraph';
import { ANALYTICS_MEMBERS, type AnalyticsMember } from '@data/analyticsMembers';
import { belayStatus, closurePct } from '@data/ropeteamDerive';
import { ApiError, ropeteamApi, type ApiTeamSnapshot, type ApiDevSnapshot } from '@services/api';

/** How often the Ropeteam snapshot is re-read. The desktop app syncs on its own
 *  cadence, so a page held open all day showed the telemetry it had at load and
 *  never moved again — stale floors that look exactly like fresh ones. */
export const TELEMETRY_POLL_MS = 30_000;

/**
 * Why the Ropeteam telemetry isn't there. `status` is the HTTP status, or 0 when
 * the request never landed.
 *
 * This exists because the snapshot fetch used to swallow every failure into a
 * silent `null`. Three completely different situations then rendered as the same
 * empty page: nobody has enrolled a device, you lack permission to see the team,
 * and the API is down. A viewer cannot act on any of them without being told
 * which one it is.
 */
export interface TelemetryError {
  status: number;
  message: string;
}

/** Team-wide telemetry is admin/manager-only — a 403 is a permission answer, not a fault. */
export const isTelemetryForbidden = (e: TelemetryError | null): boolean =>
  e?.status === 403 || e?.status === 401;

export interface OrgSource {
  /** Every person, as tree nodes. `parentId` is the reporting line, or null. */
  nodes: OrgNode[];
  /** The same people with their metrics, for the bar graph. */
  members: Member[];
  /** The same people again, in the shape the Analytics roster cards want. */
  analytics: AnalyticsMember[];
  /**
   * Tops of the org — no manager, but someone reports to them. In real mode
   * this is derived, not declared: it's how Edo is distinguished from the
   * 24 people who simply have no line set yet.
   */
  rootIds: string[];
  /** No manager AND no reports — position genuinely unknown. Shown, not hidden. */
  unassigned: OrgNode[];
  /**
   * The raw Ropeteam snapshot per user id — empty in demo mode.
   *
   * Exposed so a view that needs more than the summarised `Member` (the climb
   * floors want a real drawer: real sessions, real tasks, real cost) can read
   * the real thing rather than inventing plausible stand-ins, which is what
   * ClimbFloors used to do. Absent means the person has no device enrolled, and
   * the honest answer there is to show nothing.
   */
  devices: Record<string, ApiDevSnapshot>;
  /**
   * Why `devices` is empty, when it is. Null means the fetch succeeded — so an
   * empty `devices` with no error genuinely means "nobody has enrolled a device",
   * and a view can say so plainly instead of showing a blank.
   */
  telemetryError: TelemetryError | null;
  /** True when reading real rows; false for the demo fixture. */
  isReal: boolean;
  /**
   * The page cannot draw anything yet — the roster hasn't arrived. This does
   * NOT wait on telemetry: the tree, the names and the reporting lines come
   * from the roster alone, so blocking them on the Ropeteam snapshot (the
   * slowest of the three calls) left the page blank long after it had
   * everything it needed to render.
   */
  loading: boolean;
  /**
   * Telemetry is still in flight. Everyone reports zero until it lands, which
   * is what the metric reads already fall back to. Surfaced so a view can
   * shimmer its number columns instead of hiding the whole page.
   */
  telemetryLoading: boolean;
  /** Real mode with no reporting lines set at all — the "nothing to draw" state. */
  isEmpty: boolean;
}

const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('') || '?';

/** "renisha.gillus-int@napster.com" → "Renisha Gillus". `-int` is an employment
 *  tag (intern), not part of anyone's name — same rule the API seeder uses. */
const nameFromEmail = (email: string): string =>
  (email.split('@')[0] ?? email)
    .replace(/-int$/, '')
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');

/**
 * Whether this member has a real, synced check-in from today (local calendar
 * day) — the only honest source for "checked in". This used to be inferred
 * from device status (active/idle/away), which says whether a machine is
 * busy, not whether someone actually checked in — an active device got
 * labeled "Checking in" even mid-afternoon with no check-in call anywhere in
 * sight, and an idle-but-genuinely-quiet device read as "Checked in" with
 * nothing to back it. `lastCheckIn` below already drew this same distinction
 * for the timestamp; this applies it to the status too.
 *
 * Blocked is deliberately NOT derived here, still. Device status (and now
 * check-in presence) says whether someone has recently checked in, which is
 * not the same as a person being stuck — that has its own signals
 * (`belayStatus`), applied separately.
 */
const hasCheckedInToday = (dev: ApiDevSnapshot | undefined): boolean => {
  const today = new Date().toDateString();
  return (dev?.checkins ?? []).some((c) => new Date(c.ts).toDateString() === today);
};

export const useOrgSource = (): OrgSource => {
  const dispatch = useAppDispatch();
  const isDemo = useAppSelector(selectIsDemo);
  const dataMode = useAppSelector(selectDataMode);
  const roster = useAppSelector(selectRoster);
  const rosterStatus = useAppSelector(selectRosterStatus);
  const teams = useAppSelector(selectTeams);

  // Hold off until /api/meta has answered. 'unknown' must not be treated as
  // real — fetching the real roster while the mode is still in flight would
  // flash real names onto a page that's about to render the demo fixture.
  const modeKnown = dataMode !== 'unknown';
  const wantReal = modeKnown && !isDemo;

  useEffect(() => {
    if (!wantReal) return;
    void dispatch(fetchRoster());
    void dispatch(fetchTeams());
  }, [dispatch, wantReal]);

  // Ropeteam telemetry — the only real source of tokens / activity / stuck flags.
  // A failure here is not fatal: the roster still renders, everyone just reports
  // zero. Better a true "no telemetry" than a page that refuses to load.
  const [snapshot, setSnapshot] = useState<ApiTeamSnapshot | null>(null);
  const [snapLoading, setSnapLoading] = useState(false);
  const [telemetryError, setTelemetryError] = useState<TelemetryError | null>(null);

  useEffect(() => {
    if (!wantReal) {
      setSnapshot(null);
      setTelemetryError(null);
      return;
    }
    let cancelled = false;
    setSnapLoading(true);

    const load = async () => {
      try {
        const s = await ropeteamApi.snapshot();
        if (cancelled) return;
        setSnapshot(s);
        setTelemetryError(null);
      } catch (e) {
        if (cancelled) return;
        // Keep the last good snapshot. This used to null it, so one failed poll
        // emptied the floors — and an empty tree is indistinguishable from "the
        // team genuinely has no telemetry", which is a very different statement.
        setTelemetryError(
          e instanceof ApiError
            ? { status: e.status, message: e.message }
            : { status: 0, message: 'Could not reach the API' },
        );
      } finally {
        if (!cancelled) setSnapLoading(false);
      }
    };

    void load();
    const timer = window.setInterval(() => void load(), TELEMETRY_POLL_MS);
    // A tab left in the background is the common case for a dashboard; refresh
    // the moment it's looked at rather than making the viewer wait out a tick.
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [wantReal]);

  return useMemo<OrgSource>(() => {
    if (!wantReal) {
      // Demo: the fixture, exactly as it always was.
      return {
        nodes: NODES,
        members: buildMembers(),
        analytics: ANALYTICS_MEMBERS,
        rootIds: [ROOT_ID],
        unassigned: [],
        devices: {},
        telemetryError: null, // the fixture cannot fail to load
        isReal: false,
        loading: !modeKnown,
        telemetryLoading: false,
        isEmpty: false,
      };
    }

    const devices = snapshot?.team ?? {};

    // Which team each person is on. A user can sit on several; the first is
    // their home team (the node's colour). No team is a real answer — it shows
    // as "No team" rather than being filed under an invented one.
    const teamOf = new Map<string, string[]>();
    for (const t of teams) {
      for (const m of t.members) {
        const list = teamOf.get(m.userId) ?? [];
        list.push(t.name);
        teamOf.set(m.userId, list);
      }
    }

    // /api/users is the assignable roster (active + invited) — deactivated people
    // are already excluded upstream, so there's nothing to filter out here.
    const nodes: OrgNode[] = roster.map((u) => {
      const name = u.name?.trim() || nameFromEmail(u.email);
      const myTeams = teamOf.get(u.id) ?? [];
      const dev = devices[u.id];
      const { blocked, reason } = belayStatus(dev);
      return {
        id: u.id,
        name,
        initials: initialsOf(name),
        // Only the node's badge label. It is NOT the tree's shape: `managerId`
        // alone decides who sits under whom, so an admin intern doesn't get
        // promoted into a branch they don't manage.
        role: u.role === 'Admin' ? 'manager' : 'engineer',
        parentId: u.managerId ?? null,
        // 'slack' is the node palette's "rope is slack" — quiet, not stuck.
        // Someone with no device enrolled is quiet, not working and not blocked.
        status: blocked ? 'blocked' : dev?.status === 'active' ? 'active' : 'slack',
        cluster: myTeams[0] ?? 'No team',
        teams: myTeams,
        ...(reason ? { reason } : {}),
      };
    });

    const childrenOf = new Map<string, number>();
    for (const n of nodes) {
      if (n.parentId) childrenOf.set(n.parentId, (childrenOf.get(n.parentId) ?? 0) + 1);
    }

    // The distinction that makes an honest tree possible without a new field:
    // no manager AND has reports → a genuine top of the org (Edo).
    // no manager AND no reports  → nobody has said where they sit (Unassigned).
    const rootIds = nodes.filter((n) => !n.parentId && (childrenOf.get(n.id) ?? 0) > 0).map((n) => n.id);
    const unassigned = nodes.filter((n) => !n.parentId && (childrenOf.get(n.id) ?? 0) === 0);

    // Real profile photos, keyed by user id — the roster carries each person's
    // avatar (avatarDataUrl → avatarUrl), which the summarised Member drops
    // unless we thread it through here for the graph's hover card.
    const avatarById = new Map(roster.map((u) => [u.id, u.avatarUrl]));
    const members: Member[] = nodes.map((n) => {
      const dev = devices[n.id];
      const { blocked, reason } = belayStatus(dev);
      return {
        id: n.id,
        name: n.name,
        avatarUrl: avatarById.get(n.id) || undefined,
        team: n.cluster,
        // Real telemetry or zero. Never a stand-in figure: someone with no
        // device enrolled has burned no tokens, and the graph should say so
        // rather than draw a plausible bar.
        tokens: dev?.windows?.week?.tokens ?? 0,
        // Calendar-week twin of the line above, feeding the graph's default
        // basis. Left undefined (not 0) when the device hasn't synced it, so
        // the toggle can fall back to the rolling figure instead of drawing a
        // flat bar for someone who has in fact been burning tokens all week.
        ...(dev?.windows?.weekCalendar
          ? { tokensCalendar: dev.windows.weekCalendar.tokens }
          : {}),
        closure: closurePct(dev),
        blocked,
        status: blocked ? 'blocked' : hasCheckedInToday(dev) ? 'checked-in' : 'idle',
        // Live session text first (what they're doing right now); their most
        // recent logged check-in otherwise — real content either way, never
        // blank just because no session happens to be active this moment.
        ...(dev?.live?.text
          ? { work: dev.live.text }
          : dev?.checkins?.length
            ? { work: dev.checkins[0].text } // backend keeps these newest-first
            : {}),
        // Ropeteam's climb stage is the real thing, and its values are exactly
        // the four floors the climb view draws — no mapping, no invention.
        // Absent means no device, i.e. no signal, i.e. don't place them.
        ...(dev?.signals?.climbStage ? { climbStage: dev.signals.climbStage } : {}),
        ...(reason ? { reason } : {}),
      };
    });

    const emailOf = new Map(roster.map((u) => [u.id, u.email]));
    const memberOf = new Map(members.map((m) => [m.id, m]));

    const analytics: AnalyticsMember[] = nodes.map((n) => {
      const dev = devices[n.id];
      const m = memberOf.get(n.id);
      const hasReports = (childrenOf.get(n.id) ?? 0) > 0;
      return {
        id: n.id,
        name: n.name,
        email: emailOf.get(n.id) ?? '',
        // Earned by having people under you, not granted by an admin flag —
        // several interns are admins while the product is being built.
        role: hasReports ? 'Manager' : 'Engineer',
        team: n.cluster,
        teams: n.teams,
        status: m?.status ?? 'idle',
        blocked: m?.blocked ?? false,
        ...(m?.reason ? { blockedReason: m.reason } : {}),
        currentTask: dev?.live?.text ?? 'No activity ingested yet',
        tokens: m?.tokens ?? 0,
        closure: m?.closure ?? 0,
        // Unknown, and left unknown. The fixture derived these from a person's
        // index in an array, which looked like data and wasn't.
        openActionItems: 0,
        // The actual timestamp of their last submitted check-in — not device
        // `lastActivity` (a machine being active isn't the same as someone
        // checking in), so "Last check-in" says what it means.
        lastCheckIn: dev?.checkins?.length ? dev.checkins[0].ts : '', // newest-first
      };
    });

    return {
      nodes,
      members,
      analytics,
      rootIds,
      unassigned,
      devices,
      telemetryError,
      isReal: true,
      // Roster only. `roster.length === 0` used to stand in for this, which
      // also meant an org with genuinely no users sat on "Loading the team…"
      // forever — an empty roster is an answer, not a pending state.
      loading: rosterStatus === 'idle' || rosterStatus === 'loading',
      telemetryLoading: snapLoading,
      // Real people exist, but nobody has a reporting line yet — there is no
      // tree to draw. The page says so instead of faking a shape.
      isEmpty: nodes.length > 0 && rootIds.length === 0,
    };
  }, [wantReal, modeKnown, roster, rosterStatus, teams, snapshot, snapLoading, telemetryError]);
};
