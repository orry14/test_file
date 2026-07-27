'use strict';

// Judgment signals — the verdict about HOW someone works, computed here and
// synced as-is. The backend never derives these from summaries (see
// ropeteam.types.ts), so if this file doesn't produce a signal, nobody has one.
//
// It computes two signals. `climbStage`: which floor of the Teams page's climb
// tree a developer stands on — the four floors are fixed by the UI,
// asking → delegating → orchestrating → verifying. `closureRate`: the share of
// their recent sessions that landed the work (see computeClosureRate).
//
// ON VERIFYING, the top floor. "Reviews and confirms AI output before it ships"
// is a claim about a HUMAN's judgment, and almost nothing in a transcript
// observes it. The tempting proxies are all a machine checking a machine: `tsc`
// ran 275 times across the transcripts this rule was built against, `git diff`
// 99, `jest`/`vitest` 66. Promote on those and virtually everyone who compiles
// code lands on the top floor, which would make `verifying` a synonym for "ran a
// typechecker" and the floor worthless — worse than empty, because an empty
// floor is honestly empty while a full one flatters everybody.
//
// So the bar is DELIBERATE REVIEW: you reached this floor by explicitly asking
// for the work to be reviewed — a review skill, or a review subagent. Nothing
// else counts. At the time of writing that places NOBODY, because nobody on this
// team has ever run one, and that is the honest and useful reading: the tree says
// "this team does not review AI output yet", which is a finding, not a gap. The
// moment someone does, they appear.

/** Only sessions this recent count — a floor reached last quarter isn't where you stand now. */
const WINDOW_DAYS = 14;

/**
 * Sessions of evidence that promote you above `asking` outright. One fluke
 * shouldn't do it: this ladder is visible to a manager, which makes it exactly
 * the kind of number people optimise for.
 */
const MIN_SESSIONS = 2;

/**
 * ...or this share of everything you did, which is what keeps the rule fair to
 * people who simply work less. An absolute threshold alone is a volume tax: it
 * reads "few sessions" as "low stage" and quietly demotes the light user who
 * orchestrates every time they sit down, while the heavy user clears the bar on
 * throughput. A floor is a claim about HOW someone works, not how much.
 */
const MIN_SHARE = 0.25;

/**
 * Below this many sessions we decline to judge at all. One session is not a
 * working style, and the honest output is silence — the failure this replaces
 * was reporting a lone workflow-orchestrating session as "asks direct
 * questions, one step at a time", which is not a blank, it's a falsehood.
 */
const MIN_TO_JUDGE = 2;

/** Tool calls, summed across every subtask of a session. */
function toolCounts(session) {
  const total = {};
  for (const st of session.subtasks || []) {
    const tools = st.actions && st.actions.tools;
    if (!tools) continue;
    for (const name of Object.keys(tools)) {
      total[name] = (total[name] || 0) + tools[name];
    }
  }
  return total;
}

/**
 * How much did this one session delegate?
 *
 * A delegation shows up twice — as the `Task`/`Agent`/`Workflow` tool call, and
 * again as the folded child transcript it spawned. Summing them would double
 * every hand-off and promote a single delegation to "multiple agents", so take
 * whichever source saw more rather than adding them.
 */
function delegationCounts(session) {
  const tools = toolCounts(session);
  const runs = session.agentRuns || [];
  const workflows = Math.max(
    tools.Workflow || 0,
    runs.filter((r) => r.kind === 'workflow').length,
  );
  const agents = Math.max(
    (tools.Task || 0) + (tools.Agent || 0),
    runs.filter((r) => r.kind === 'subagent').length,
  );
  return { agents, workflows };
}

/**
 * Skills that ARE a review of AI output. Deliberately a closed list of things a
 * person had to choose to run, not a pattern that a routine build command can
 * trip. Plugin-namespaced invocations ("some-plugin:code-review") match on the
 * last segment.
 */
const REVIEW_SKILLS = new Set(['code-review', 'security-review', 'review', 'verify', 'ultrareview']);

/** Subagents whose whole job is to review/verify/audit someone's work. */
const REVIEW_SUBAGENT = /review|verif|audit|security/i;

/** Did this session deliberately put the work up for review? */
function reviewedInSession(session) {
  for (const st of session.subtasks || []) {
    const a = st.actions;
    if (!a) continue;
    for (const s of a.skills || []) {
      if (REVIEW_SKILLS.has(String(s).split(':').pop().toLowerCase())) return true;
    }
    for (const t of a.subagents || []) {
      if (REVIEW_SUBAGENT.test(String(t))) return true;
    }
  }
  return false;
}

/**
 * Which stages this one session DEMONSTRATES — a set, not a rank.
 *
 * Modelling it as a single ranked label would force verifying to sit "above"
 * orchestrating and inherit its evidence, quietly asserting that anyone who
 * reviewed also ran multiple agents. They are simply different acts: you can
 * review without delegating, and delegate without ever reviewing. Only the
 * genuine implication is encoded — orchestrating a workflow IS delegating.
 */
function stagesForSession(session) {
  const { agents, workflows } = delegationCounts(session);
  return {
    // "Asks direct questions, one step at a time" — the floor any session clears.
    asking: true,
    // "Hands off well-scoped tasks end to end."
    delegating: agents > 0 || workflows > 0,
    // "Runs multiple agents or workflows at once" — a workflow IS orchestration
    // by construction; so are two or more agents in one session.
    orchestrating: workflows > 0 || agents >= 2,
    // "Reviews and confirms AI output before it ships."
    verifying: reviewedInSession(session),
  };
}

/** The highest floor a single session demonstrates. */
function stageForSession(session) {
  const st = stagesForSession(session);
  if (st.verifying) return 'verifying';
  if (st.orchestrating) return 'orchestrating';
  if (st.delegating) return 'delegating';
  return 'asking';
}

/**
 * The highest floor reached with enough evidence, over the trailing window.
 *
 * Each floor is counted on ITS OWN evidence — the sessions that actually
 * demonstrated it — rather than by summing ranks, so no floor can be reached on
 * the strength of a different one. Returns undefined when there isn't enough
 * activity to judge: no signal is not the same as stage zero, and the Teams page
 * shows someone with no signal on no floor rather than parking them at the bottom.
 */
function computeClimbStage(sessions, now = Date.now()) {
  const cutoff = now - WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const counts = { asking: 0, delegating: 0, orchestrating: 0, verifying: 0 };
  let total = 0;

  for (const s of sessions || []) {
    // Only the developer's own sessions. dataReader promotes an agent/workflow
    // transcript to top level when it can't find the parent that spawned it —
    // that's a machine's transcript, and counting it as a human "asking" would
    // dilute the very person whose delegation produced it.
    if (s.agentKind !== 'main') continue;
    const ts = Date.parse(s.lastTs || s.firstTs || '');
    if (!Number.isFinite(ts) || ts < cutoff) continue;
    const stages = stagesForSession(s);
    for (const key of Object.keys(counts)) if (stages[key]) counts[key] += 1;
    total += 1;
  }

  if (total < MIN_TO_JUDGE) return undefined;

  // Either enough sessions outright, or enough of what they actually did.
  const promoted = (n) => n > 0 && (n >= MIN_SESSIONS || n / total >= MIN_SHARE);

  // Highest floor first.
  if (promoted(counts.verifying)) return 'verifying';
  if (promoted(counts.orchestrating)) return 'orchestrating';
  if (promoted(counts.delegating)) return 'delegating';
  return 'asking';
}

/**
 * Did this one session LAND its work? A session closes when it shows any of the
 * three honest marks of finishing — and stays open otherwise. We OR three
 * signals rather than demand one, so no single working style is penalised: the
 * developer who lives in to-do lists, the one who commits, and the one who runs
 * a review each get credit for the way they actually close things out.
 *
 * `closureEvidence.finalTodos` / `.committed` come from dataReader (facts a
 * transcript records); `reviewedInSession` is the same deliberate-review test
 * the climb ladder's top floor uses. Notably absent: "ran a build / typechecker"
 * — that a build COMMAND ran says nothing about whether it PASSED, and promoting
 * on it would make closure a synonym for "compiled once", the same trap the
 * verifying floor was written to avoid.
 */
function sessionClosed(session) {
  const c = (session && session.closure) || {};
  // A to-do list that ended fully checked. Requires real items — an empty list
  // is not a completed one.
  if (c.finalTodos && c.finalTodos.total > 0 && c.finalTodos.completed === c.finalTodos.total) return true;
  // A commit landed the work.
  if (c.committed) return true;
  // The work was deliberately put up for review before shipping.
  if (reviewedInSession(session)) return true;
  return false;
}

/**
 * The share of a developer's own recent sessions that landed their work — a
 * 0–1 fraction, the shape `JudgmentSignals.closureRate` expects (the UI's
 * closurePct() multiplies by 100).
 *
 * Same trailing window, same main-only filter, and the same MIN_TO_JUDGE gate as
 * the climb stage: below it we return undefined, not 0. "No signal" and "closed
 * nothing" are different claims — a member with one session hasn't demonstrated a
 * closure habit either way, and reporting them at 0% would read as "never
 * finishes anything", which is a falsehood, not a blank.
 */
function computeClosureRate(sessions, now = Date.now()) {
  const cutoff = now - WINDOW_DAYS * 24 * 60 * 60 * 1000;
  let total = 0;
  let closed = 0;

  for (const s of sessions || []) {
    // Only the developer's own sessions — same reasoning as computeClimbStage:
    // a folded agent/workflow transcript is a machine's work, not the human's.
    if (s.agentKind !== 'main') continue;
    const ts = Date.parse(s.lastTs || s.firstTs || '');
    if (!Number.isFinite(ts) || ts < cutoff) continue;
    total += 1;
    if (sessionClosed(s)) closed += 1;
  }

  if (total < MIN_TO_JUDGE) return undefined;
  // Three decimals is finer than the UI's whole-percent display, and keeps the
  // synced JSON stable so sync.cjs's change-detection doesn't churn on noise.
  return Math.round((closed / total) * 1000) / 1000;
}

/**
 * Trailing baseline compared against the current WINDOW_DAYS — long enough to
 * smooth over one unusual recent fortnight (a quiet week, a vacation, a slow
 * sprint) rather than false-flag on it. This is a private, personal nudge, not
 * a dashboard number — a false positive here costs more than a missed one.
 */
const BASELINE_DAYS = 42; // ~6 weeks, ending where the current window begins

/** How much higher tokens-per-session needs to be, current vs baseline, to
 *  count as "climbing" rather than ordinary week-to-week variance. */
const DIVERGENCE_TOKEN_MULTIPLIER = 1.5;

/**
 * Tokens-per-session and closure rate for one window of a developer's own
 * MAIN sessions in [fromMs, toMs). Returns undefined below MIN_TO_JUDGE —
 * same gate as computeClosureRate, applied per-window here since a
 * divergence judgment needs real evidence on BOTH sides of the comparison.
 */
function windowStats(sessions, fromMs, toMs) {
  let total = 0;
  let closed = 0;
  let tokens = 0;
  for (const s of sessions || []) {
    if (s.agentKind !== 'main') continue;
    const ts = Date.parse(s.lastTs || s.firstTs || '');
    if (!Number.isFinite(ts) || ts < fromMs || ts >= toMs) continue;
    total += 1;
    if (sessionClosed(s)) closed += 1;
    tokens += s.tokens || 0;
  }
  if (total < MIN_TO_JUDGE) return undefined;
  return { tokensPerSession: tokens / total, closureRate: closed / total };
}

/**
 * Tokens up a lot per session while closure hasn't improved at all, current
 * WINDOW_DAYS vs the BASELINE_DAYS before that — routed privately as a
 * nudge, never a score or a comparison to anyone else.
 *
 * Compares tokens PER SESSION, not raw totals: doing more sessions this
 * period isn't a problem — that's just more work, and closure would be
 * expected to track it. What's concerning is each attempt costing
 * meaningfully more than it used to without landing proportionally more of
 * them. Closure improving at all — even slightly — never flags, however much
 * tokens moved: that's someone taking on more and finishing more to match.
 *
 * Both windows independently need MIN_TO_JUDGE evidence (via windowStats);
 * returns undefined, not false, when either side can't be judged — "no
 * signal" and "no divergence" are different claims, same reasoning as
 * climbStage and closureRate.
 */
function computeDivergenceFlag(sessions, now = Date.now()) {
  const currentFrom = now - WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const baselineFrom = currentFrom - BASELINE_DAYS * 24 * 60 * 60 * 1000;

  const current = windowStats(sessions, currentFrom, now + 1);
  const baseline = windowStats(sessions, baselineFrom, currentFrom);
  if (!current || !baseline) return undefined;

  const tokensClimbing = current.tokensPerSession >= baseline.tokensPerSession * DIVERGENCE_TOKEN_MULTIPLIER;
  const closureNotImproved = current.closureRate <= baseline.closureRate;
  return tokensClimbing && closureNotImproved;
}

/**
 * The `signals` payload body. `climbStage: null` is deliberate rather than an
 * omitted key: the server MERGES this into the stored signals, so a member who
 * goes quiet — on leave, on another project, gone — would otherwise stand on
 * their last floor forever, with nothing able to take them down from it. Null
 * is how we say "no signal any more", and the Teams page reads it as no floor.
 * Same reasoning for closureRate and divergenceFlag below.
 */
function buildSignals(sessions, now = Date.now()) {
  return {
    climbStage: computeClimbStage(sessions, now) ?? null,
    closureRate: computeClosureRate(sessions, now) ?? null,
    divergenceFlag: computeDivergenceFlag(sessions, now) ?? null,
  };
}

module.exports = {
  buildSignals,
  computeClimbStage,
  computeClosureRate,
  computeDivergenceFlag,
  windowStats,
  sessionClosed,
  stageForSession,
  stagesForSession,
  reviewedInSession,
  delegationCounts,
  WINDOW_DAYS,
  BASELINE_DAYS,
  DIVERGENCE_TOKEN_MULTIPLIER,
  MIN_SESSIONS,
  MIN_SHARE,
  MIN_TO_JUDGE,
};
