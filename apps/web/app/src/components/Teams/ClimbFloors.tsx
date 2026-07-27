import React, { useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangle, ChevronRight } from 'lucide-react';
import { buildMembers, CORAL, teamColor, type Member } from '@components/Dashboard/TeamOverviewGraph';
import { MemberDrawer, devToDrawerMember, type DrawerMember } from '@components/Teams/MemberDrawer';
import type { ApiDevSnapshot } from '@services/api';
import { isTelemetryForbidden, TELEMETRY_POLL_MS, useOrgSource } from '@data/orgSource';

/**
 * "Climb progress" — a floors visualization (inspired by book-club reading
 * trackers): each floor is a climb stage, from asking one-off questions up to
 * verifying multi-agent output, and each floor shows who's reached it.
 *
 * DEMO uses the fixture below: invented people, an invented stage, and invented
 * drawer contents (tasks, projects, cost). REAL uses neither — Ropeteam reports
 * a genuine `climbStage`, whose four values are exactly these four floors, so
 * real people are placed by real signal and their drawer shows their real
 * sessions.
 *
 * This component rendered the fixture in BOTH modes. On real, that put invented
 * colleagues with invented projects on the Teams page of a live product, beside
 * the actual roster, indistinguishable from it. Someone with no device enrolled
 * now appears on no floor at all — no signal is not the same as stage zero, and
 * the honest answer to "how is this person climbing" is nothing.
 */

/** Reads a theme CSS var at runtime — inline `style`/SVG props are plain JS
 *  values and can't reference Tailwind utility classes, so this is how they
 *  stay token-backed. */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

type ClimbStage = 'asking' | 'delegating' | 'orchestrating' | 'verifying';

interface Floor {
  key: ClimbStage;
  title: string;
  subtitle: string;
}

// First entry renders at the top of the stack — the most advanced stage.
const FLOORS: Floor[] = [
  { key: 'verifying', title: 'Verifying', subtitle: 'Reviews and confirms AI output before it ships' },
  { key: 'orchestrating', title: 'Orchestrating', subtitle: 'Runs multiple agents or workflows at once' },
  { key: 'delegating', title: 'Delegating', subtitle: 'Hands off well-scoped tasks end to end' },
  { key: 'asking', title: 'Asking', subtitle: 'Asks direct questions, one step at a time' },
];

interface ClimbMember extends Member {
  stage: ClimbStage;
  isYou?: boolean;
  /**
   * The real Ropeteam snapshot, in real mode. When present the drawer is built
   * from it and every field below is ignored — those are the fixture's invented
   * contents and exist only for demo.
   */
  dev?: ApiDevSnapshot;
  project?: string;
  repository?: string;
  summary?: string;
  tasks?: { id: string; title: string; costUsd: number; resolved?: boolean }[];
  checkins?: { type: string; text: string }[];
  usage?: DrawerMember['usage'];
  activity?: { t: string; value: number }[];
}

/** Deterministic pseudo-random in [0,1) from a string seed — stable across reloads. */
const seedRand = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const x = Math.sin(h + 1) * 43758.5453;
  return x - Math.floor(x);
};

export const stageFor = (id: string): ClimbStage => {
  const r = seedRand(`climb:${id}`);
  if (r < 0.34) return 'asking';
  if (r < 0.64) return 'delegating';
  if (r < 0.86) return 'orchestrating';
  return 'verifying';
};

const initials = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length >= 2 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
};

// Extra mock fields the drawer needs that buildMembers() doesn't carry —
// invented locally rather than touching the shared Overview mock generator.
const TASK_TITLES = [
  'Fix OTP rate limiter', 'Digest endpoint tests', 'Onboarding wizard copy',
  'Roster table pagination', 'Cosmos query tuning', 'Design tokens pass',
  'Webhook flakiness on staging', 'Twin voice-call overlay', 'Auth guard hardening',
  'Notification badges', 'Search-bar wiring', 'Heatmap deprecation',
];
const CHECKIN_TEMPLATES: { type: string; text: string }[] = [
  { type: 'doing', text: 'Wiring up the new endpoint, should land today' },
  { type: 'blocker', text: 'Blocked on a flaky staging webhook' },
  { type: 'win', text: 'Shipped the pagination fix, closure looks good' },
];
// Repos this org actually has — kept in sync with the projects list so the
// drawer's "working on" chip points somewhere real.
const PROJECTS: { name: string; repository: string }[] = [
  { name: 'lead_new', repository: 'touchcastllc/team-management-ui' },
  { name: 'napster-theme', repository: 'touchcastllc/napster-theme' },
  { name: 'connect', repository: 'touchcastllc/connect' },
  { name: 'twin-service', repository: 'touchcastllc/twin-service' },
];
const round2 = (n: number) => Math.round(n * 100) / 100;

export const buildDrawerExtras = (id: string, tokens: number) => {
  const { name: project, repository } = PROJECTS[Math.floor(seedRand(`project:${id}`) * PROJECTS.length)];

  const taskCount = 2 + Math.floor(seedRand(`tasks:${id}`) * 4);
  const tasks = Array.from({ length: taskCount }, (_, i) => {
    const idx = Math.floor(seedRand(`task:${id}:${i}`) * TASK_TITLES.length);
    const resolvedRoll = seedRand(`resolved:${id}:${i}`);
    return {
      id: `${id}-t${i}`,
      title: TASK_TITLES[idx],
      costUsd: round2(3 + seedRand(`taskcost:${id}:${i}`) * 40),
      resolved: resolvedRoll < 0.6 ? true : resolvedRoll < 0.85 ? false : undefined,
    };
  });
  const doneCount = tasks.filter((t) => t.resolved === true).length;
  const summary = `Focused on ${project} today — ${doneCount}/${tasks.length} tasks closed, currently on "${tasks[tasks.length - 1].title.toLowerCase()}".`;

  const checkinCount = Math.floor(seedRand(`checkins:${id}`) * 3);
  const checkins = Array.from({ length: checkinCount }, (_, i) => {
    const idx = Math.floor(seedRand(`checkin:${id}:${i}`) * CHECKIN_TEMPLATES.length);
    return CHECKIN_TEMPLATES[idx];
  });

  const todayCost = Math.max(0.5, (tokens / 2.6e8) * (8 + seedRand(`u1:${id}`) * 20));
  const usage = {
    today: {
      cost: round2(todayCost),
      tokens: Math.round(tokens * 0.02),
      prompts: Math.round(5 + seedRand(`p1:${id}`) * 20),
    },
    yesterday: {
      cost: round2(todayCost * (0.8 + seedRand(`u2:${id}`) * 0.6)),
      tokens: Math.round(tokens * 0.03),
      prompts: Math.round(8 + seedRand(`p2:${id}`) * 25),
    },
    week: {
      cost: round2(todayCost * 6),
      tokens: Math.round(tokens * 0.5),
      prompts: Math.round(60 + seedRand(`p3:${id}`) * 100),
    },
    month: {
      cost: round2(todayCost * 22),
      tokens,
      prompts: Math.round(250 + seedRand(`p4:${id}`) * 400),
    },
  };

  // Last 10 days, oldest first — a trend line, not a headline number.
  const now = Date.now();
  const activity = Array.from({ length: 10 }, (_, i) => {
    const dayOffset = 9 - i;
    const base = todayCost * (0.5 + seedRand(`act:${id}:${i}`));
    return { t: new Date(now - dayOffset * 86_400_000).toISOString(), value: round2(base) };
  });

  return { project, repository, summary, tasks, checkins, usage, activity };
};

const buildClimbMembers = (): ClimbMember[] => {
  const base = buildMembers().map((m) => ({
    ...m,
    stage: stageFor(m.id),
    ...buildDrawerExtras(m.id, m.tokens),
  }));
  // Synthetic "you" marker — same shape as everyone else — so the highlighted
  // avatar from the reference image has somewhere to sit.
  const you: ClimbMember = {
    id: 'you',
    name: 'You',
    team: base[0]?.team ?? 'Growth',
    tokens: 0,
    closure: 0,
    blocked: false,
    status: 'in-progress',
    stage: 'orchestrating',
    isYou: true,
    ...buildDrawerExtras('you', 5_000_000),
  };
  return [...base, you];
};

/**
 * Real mode. Only people whose device actually reports a climb stage are placed;
 * everyone else is genuinely unmeasured and is left off the floors rather than
 * parked on the bottom one, which would read as "asking" — a judgment nobody made.
 */
const buildRealClimbMembers = (
  members: Member[],
  devices: Record<string, ApiDevSnapshot>,
): ClimbMember[] =>
  members
    .filter((m) => m.climbStage)
    .map((m) => ({
      ...m,
      stage: m.climbStage as ClimbStage,
      dev: devices[m.id],
    }));

const toDrawerMember = (m: ClimbMember): DrawerMember =>
  // Real person → their real snapshot, mapped by the same function the rest of
  // the app uses, so the climb drawer and the member drawer can't disagree.
  m.dev ? devToDrawerMember(m.dev, m.team) : fixtureDrawerMember(m);

const fixtureDrawerMember = (m: ClimbMember): DrawerMember => ({
  id: m.id,
  name: m.name,
  team: m.team,
  presence: m.isYou ? 'active' : m.blocked ? 'idle' : 'active',
  lastActivity: null,
  climbStage: m.stage,
  blocked: m.blocked,
  blockedReason: m.reason,
  needsInput: m.status === 'needs-input',
  currentProject: m.project,
  repository: m.repository,
  summary: m.summary,
  // Fixture-only path, so these are always populated by buildDrawerExtras; the
  // fallbacks just satisfy the optional fields the real path leaves unset.
  tasks: m.tasks ?? [],
  activity: m.activity ?? [],
  checkins: m.checkins ?? [],
  usage: m.usage,
});

const AvatarChip: React.FC<{ m: ClimbMember; onSelect: (m: ClimbMember) => void }> = ({ m, onSelect }) => {
  const label = m.isYou
    ? 'You'
    : m.blocked
      ? `${m.name} — needs a belay${m.reason ? `: ${m.reason}` : ''}`
      : m.status === 'needs-input'
        ? `${m.name} — needs input`
        : `${m.name} · ${m.team}`;
  const fill = m.isYou ? cssVar('--color-primary', '#4E6BFF') : m.blocked ? CORAL : m.status === 'needs-input' ? cssVar('--color-primary', '#4E6BFF') : null;
  return (
    <button
      type="button"
      onClick={() => onSelect(m)}
      className="flex flex-col items-center gap-1"
      title={label}
    >
      <span
        className={clsx(
          'grid h-8 w-8 shrink-0 place-items-center rounded-full border n-label-medium transition-transform hover:scale-105',
          !fill && 'border-white/15 bg-white/5 text-text-secondary',
        )}
        style={fill ? { backgroundColor: fill, borderColor: fill, color: '#fff' } : undefined}
      >
        {initials(m.name)}
      </span>
      {m.isYou && <span className="n-label-regular text-primary-light">YOU</span>}
    </button>
  );
};

export const ClimbFloors: React.FC = () => {
  const org = useOrgSource();
  const members = useMemo(
    () => (org.isReal ? buildRealClimbMembers(org.members, org.devices) : buildClimbMembers()),
    [org.isReal, org.members, org.devices],
  );
  const [selected, setSelected] = useState<ClimbMember | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const attentionRowRefs = useRef(new Map<string, HTMLButtonElement>());
  const highlightTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const byStage = useMemo(() => {
    const map: Record<ClimbStage, ClimbMember[]> = {
      asking: [],
      delegating: [],
      orchestrating: [],
      verifying: [],
    };
    members.forEach((m) => map[m.stage].push(m));
    return map;
  }, [members]);

  const needsBelay = useMemo(() => members.filter((m) => m.blocked), [members]);
  const needsInput = useMemo(
    () => members.filter((m) => !m.blocked && m.status === 'needs-input'),
    [members],
  );
  const inAttentionIds = useMemo(
    () => new Set([...needsBelay, ...needsInput].map((m) => m.id)),
    [needsBelay, needsInput],
  );

  // Opens the drawer, and — if this person also shows up in "Needs
  // attention" below — scrolls their row into view and flashes it so the
  // two views stay linked instead of the list requiring a manual scan.
  const handleSelect = (m: ClimbMember) => {
    setSelected(m);
    if (highlightTimeout.current) clearTimeout(highlightTimeout.current);
    if (inAttentionIds.has(m.id)) {
      setHighlightId(m.id);
      attentionRowRefs.current.get(m.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      highlightTimeout.current = setTimeout(() => setHighlightId((h) => (h === m.id ? null : h)), 2200);
    } else {
      setHighlightId(null);
    }
  };

  // Real mode with nobody on a floor. Drawing four empty floors would imply the
  // org is measured and flat on the bottom rung; it isn't measured at all.
  //
  // WHY the floors are empty decides what the reader should do about it, and the
  // three reasons need three different sentences. This used to print the "enrol a
  // device" line unconditionally — so a manager-only 403, or an API that was
  // simply down, both read as "your team hasn't installed the app", sending
  // someone off to fix an enrolment that was never broken.
  if (org.isReal && members.length === 0) {
    const err = org.telemetryError;
    const reason = isTelemetryForbidden(err) ? (
      <>
        Team telemetry is visible to admins and team managers only — your account can’t read the
        org-wide climb signal, so there’s nothing to place here.
      </>
    ) : err ? (
      <>
        Couldn’t load team telemetry ({err.status ? `HTTP ${err.status}` : 'no response'}
        {err.message ? ` — ${err.message}` : ''}). This is a fetch failure, not a verdict about
        anyone; retrying every {Math.round(TELEMETRY_POLL_MS / 1000)}s.
      </>
    ) : (
      <>
        No climb signal yet — nobody on the roster has a device reporting one. Enrol the desktop app
        on Ropeteam and people appear on their floor as it syncs.
      </>
    );

    return (
      <div className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
        <h2 className="n-h4 text-text-primary">Climb progress</h2>
        <p className="n-label-regular text-text-muted">{reason}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      <div>
        <h2 className="n-h4 text-text-primary">Climb progress</h2>
        <p className="mt-0.5 n-label-regular text-text-muted">
          where the org sits on the ladder · <span style={{ color: CORAL }}>coral = needs a belay</span>{' '}
          · <span style={{ color: cssVar('--color-primary', '#4E6BFF') }}>accent = needs input</span>
        </p>
      </div>

      <div className="flex flex-col">
        {FLOORS.map((floor, i) => {
          const people = byStage[floor.key];
          const isLast = i === FLOORS.length - 1;
          return (
            <div key={floor.key} className="relative flex gap-4 pb-6 last:pb-0">
              {/* Connecting rail */}
              <div className="relative flex w-8 shrink-0 flex-col items-center">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/15 bg-white/5 n-label-medium text-text-secondary">
                  {FLOORS.length - i}
                </span>
                {!isLast && <span className="mt-1 w-px flex-1 border-l border-dashed border-white/15" />}
              </div>

              {/* Floor content */}
              <div className="flex flex-1 flex-col gap-3 pt-1">
                <div>
                  <h3 className="n-p3-medium text-text-primary">{floor.title}</h3>
                  <p className="n-label-regular text-text-muted">{floor.subtitle}</p>
                </div>
                {people.length === 0 ? (
                  <p className="n-label-regular text-text-dim">Nobody here yet.</p>
                ) : (
                  <div className="flex flex-wrap gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
                    {people.map((m) => (
                      <AvatarChip key={m.id} m={m} onSelect={handleSelect} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {(needsBelay.length > 0 || needsInput.length > 0) && (
        <div className="flex flex-col gap-3 border-t border-white/[0.06] pt-4">
          <div className="flex items-center gap-2">
            <AlertTriangle size={15} style={{ color: CORAL }} />
            <h3 className="n-p3-medium text-text-primary">Needs attention</h3>
            <span className="n-label-regular text-text-muted">— reach out privately, never public</span>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Needs a belay */}
            <div className="flex flex-col gap-2">
              <h4 className="n-label-semibold uppercase tracking-wide" style={{ color: CORAL }}>
                Needs a belay · {needsBelay.length}
              </h4>
              {needsBelay.length === 0 ? (
                <p className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center n-label-regular text-text-dim">
                  Nobody here.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {needsBelay.map((m) => (
                    <button
                      key={m.id}
                      ref={(el) => {
                        if (el) attentionRowRefs.current.set(m.id, el);
                        else attentionRowRefs.current.delete(m.id);
                      }}
                      type="button"
                      onClick={() => handleSelect(m)}
                      className={clsx(
                        'flex items-center gap-3 rounded-xl border bg-white/[0.03] p-3 text-left transition-colors hover:bg-white/[0.06]',
                        highlightId === m.id ? 'border-white/25 bg-white/[0.09]' : 'border-white/[0.07]',
                      )}
                      style={{ borderLeft: `3px solid ${CORAL}` }}
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="n-p3-medium text-text-primary">{m.name}</span>
                          <span
                            className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium leading-none"
                            style={{ background: `${teamColor(m.team)}22`, color: teamColor(m.team) }}
                          >
                            {m.team}
                          </span>
                        </div>
                        <p className="n-p3 text-text-secondary">{m.reason}</p>
                        <p className="n-label-regular text-text-dim">{m.closure}% closure</p>
                      </div>
                      <ChevronRight size={16} className="shrink-0 text-text-muted" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Needs input */}
            <div className="flex flex-col gap-2">
              <h4 className="n-label-semibold uppercase tracking-wide" style={{ color: cssVar('--color-primary', '#4E6BFF') }}>
                Needs input · {needsInput.length}
              </h4>
              {needsInput.length === 0 ? (
                <p className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center n-label-regular text-text-dim">
                  Nobody here.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {needsInput.map((m) => (
                    <button
                      key={m.id}
                      ref={(el) => {
                        if (el) attentionRowRefs.current.set(m.id, el);
                        else attentionRowRefs.current.delete(m.id);
                      }}
                      type="button"
                      onClick={() => handleSelect(m)}
                      className={clsx(
                        'flex items-center gap-3 rounded-xl border bg-white/[0.03] p-3 text-left transition-colors hover:bg-white/[0.06]',
                        highlightId === m.id ? 'border-white/25 bg-white/[0.09]' : 'border-white/[0.07]',
                      )}
                      style={{ borderLeft: `3px solid ${cssVar('--color-primary', '#4E6BFF')}` }}
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="n-p3-medium text-text-primary">{m.name}</span>
                          <span
                            className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium leading-none"
                            style={{ background: `${teamColor(m.team)}22`, color: teamColor(m.team) }}
                          >
                            {m.team}
                          </span>
                        </div>
                        <p className="n-p3 text-text-secondary">Flagged by the twin for a decision</p>
                        <p className="n-label-regular text-text-dim">climb: {m.stage}</p>
                      </div>
                      <ChevronRight size={16} className="shrink-0 text-text-muted" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <MemberDrawer
        member={selected ? toDrawerMember(selected) : null}
        onClose={() => {
          setSelected(null);
          setHighlightId(null);
        }}
      />
    </div>
  );
};

export default ClimbFloors;
