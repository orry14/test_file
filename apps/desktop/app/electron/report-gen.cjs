'use strict';

// Structured work reports + the team digest, generated on THIS machine.
//
// Same contract as story-gen.cjs — the server owns the evidence and the prompt,
// the local `claude` CLI runs it on the member's own subscription, the result is
// pushed back — with two differences:
//
//  1. The model returns JSON, not prose. Items carry a complexity/impact/
//     execution rubric and the session ids they were derived from, so a manager
//     can click any claim through to the work behind it.
//  2. A manager/admin device ALSO generates the team digest: every member's
//     items re-scored on one scale, plus what needs the manager. The server
//     decides whether this device is allowed a digest prompt — we ask, and take
//     'insufficient' for an answer.
//
// The digest is why this runs at all on a manager's laptop. The server can
// generate it too (that is the fallback when nobody's app is open), but doing it
// here means no shared API key is needed for the common case.

const sync = require('./sync.cjs');
const cli = require('./claude-cli.cjs');

// Windows the manager UI offers, generated proactively so any filter has
// something to read. Must match the server's cache keying (windowFrom) and the
// labels in src/lib/aggregate.js.
function midnightDate() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
function mondayThisWeekDate() {
  const d = midnightDate();
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}
function reportWindows() {
  const now = new Date();
  const q = Math.floor(now.getMonth() / 3);
  return [
    { label: 'This Week', from: mondayThisWeekDate().toISOString() },
    { label: 'Today', from: midnightDate().toISOString() },
    { label: 'This Month', from: new Date(now.getFullYear(), now.getMonth(), 1).toISOString() },
    { label: 'Quarter', from: new Date(now.getFullYear(), q * 3, 1).toISOString() },
    { label: 'Year', from: new Date(now.getFullYear(), 0, 1).toISOString() },
    { label: 'All Time', from: new Date(0).toISOString() },
  ];
}

// Don't compete with the member's real work — the full sweep waits for idle.
const IDLE_GAP_MS = 5 * 60 * 1000;
// Mid-work, only Today is kept fresh, and only this often. These runs spend
// the member's own subscription — the same quota they code with — so one
// small window per interval is the ceiling a workday can absorb. The other
// windows catch up on the idle sweep.
const ACTIVE_REFRESH_GAP_MS = 10 * 60 * 1000;
// One window per step, spread across ticks rather than fired as a batch.
const PER_WINDOW_GAP_MS = 30 * 1000;
// A report is bigger than a story, and bigger again since it became a day
// spine — several paragraphs per session rather than a handful of items. 180s
// was sized for the old shape and would kill a normal week's report on a
// member's own machine, quietly pushing them onto the server fallback.
const RUN_TIMEOUT_MS = 420 * 1000;
// The digest re-scores the whole team in one pass, so it scales with headcount:
// measured at ~6 minutes for 18 members. At 240s it was killed every time on any
// real team, which is why no manager machine ever produced one — the free path
// looked simply absent rather than broken. Sized for a team several times larger.
const DIGEST_TIMEOUT_MS = 900 * 1000;
// Manager role is asked for once and reused; it changes about never.
const ROLE_TTL_MS = 60 * 60 * 1000;
// The digest covers the team, so it does not need per-window rotation — the
// week is the window a manager actually reads.
const DIGEST_GAP_MS = 10 * 60 * 1000;
// 1:1 cards are small and only wanted occasionally; one member per pass.
const PREP_GAP_MS = 3 * 60 * 1000;
const PREP_TIMEOUT_MS = 120 * 1000;

let inFlight = false;
let windowCursor = 0;
let lastStepAt = 0;
let lastActiveRefreshAt = 0;
let coveredActivityMs = 0;
let lastDigestAt = 0;
let lastPrepAt = 0;
let role = { at: 0, isManager: false, isAdmin: false };
let lastStatus = { at: 0, window: '', outcome: 'none' };

function init(userDataPath) {
  cli.init(userDataPath);
}

// Org switch: the cached role and the sweep-done markers all describe the OLD
// org — without this, a manager in the new org waits out the role TTL and the
// covered-activity marker suppresses every report until new local work arrives.
function reset() {
  windowCursor = 0;
  lastStepAt = 0;
  lastActiveRefreshAt = 0;
  coveredActivityMs = 0;
  lastDigestAt = 0;
  lastPrepAt = 0;
  role = { at: 0, isManager: false, isAdmin: false };
  lastStatus = { at: 0, window: '', outcome: 'none' };
}

/**
 * Is this account allowed to see the whole team? Cached for an hour — the
 * server re-checks on every call anyway, so this is purely to avoid asking on
 * every tick.
 */
async function isManagerAccount(settings) {
  const now = Date.now();
  if (now - role.at < ROLE_TTL_MS) return role.isManager || role.isAdmin;
  const orgAtStart = (sync.getIdentity() || {}).orgId;
  try {
    const r = await sync.fetchMyRole({ settings });
    // An org switch mid-read would cache the OLD org's role in the new org
    // for up to an hour — reset() just cleared it, keep it cleared.
    if ((sync.getIdentity() || {}).orgId !== orgAtStart) return role.isManager || role.isAdmin;
    role = { at: now, isManager: !!(r && r.isManager), isAdmin: !!(r && r.isAdmin) };
  } catch {
    if ((sync.getIdentity() || {}).orgId === orgAtStart) role = { at: now, isManager: false, isAdmin: false };
  }
  return role.isManager || role.isAdmin;
}

/**
 * One window's report: ask the server what to do, run it locally, push it back.
 * Returns { report } | { skipped } | { error } — never throws for the expected
 * outcomes, so the proactive loop treats them as quiet skips.
 */
async function generateReportForWindow({ settings, from, window }) {
  const orgAtStart = (sync.getIdentity() || {}).orgId;
  const prep = await sync.fetchReportEvidence({ settings, from, window });
  if (prep && prep.status === 'up_to_date') return { report: prep.report };
  if (!prep || prep.status !== 'ok') {
    return { skipped: (prep && (prep.status || prep.reason)) || 'no-evidence' };
  }

  const gen = await cli.runJson(prep.prompt, prep.model, RUN_TIMEOUT_MS);
  if (gen.error) return { error: gen.error };
  if (!gen.data || typeof gen.data !== 'object') return { error: 'not-an-object' };

  // The CLI runs for minutes; if the device switched orgs meanwhile, this
  // report was built from the OLD org's evidence and pushing it now would
  // sign it into the new one.
  if ((sync.getIdentity() || {}).orgId !== orgAtStart) return { skipped: 'org-changed' };
  const saved = await sync.pushReport({
    settings,
    from: prep.from,
    to: prep.to,
    window: prep.windowLabel || window,
    report: gen.data,
    model: `${prep.model || 'claude'} (member CLI)`,
  });
  cli.cleanupScratchTranscripts();
  return { report: saved && saved.items ? saved : gen.data };
}

/**
 * The team digest — manager/admin devices only. The server refuses to assemble
 * a prompt for anyone else, so an 'insufficient' here is the normal answer for a
 * plain member and costs nothing.
 */
async function generateDigest({ settings, from, window }) {
  const orgAtStart = (sync.getIdentity() || {}).orgId;
  const prep = await sync.fetchDigestEvidence({ settings, from, window });
  if (prep && prep.status === 'up_to_date') return { skipped: 'up-to-date' };
  if (!prep || prep.status !== 'ok') {
    return { skipped: (prep && (prep.status || prep.reason)) || 'no-evidence' };
  }

  const gen = await cli.runJson(prep.prompt, prep.model, DIGEST_TIMEOUT_MS);
  if (gen.error) return { error: gen.error };
  if (!gen.data || typeof gen.data !== 'object') return { error: 'not-an-object' };

  // The digest embeds the whole OLD-org team's work — a switch mid-generation
  // must drop it, never sign it into the new org.
  if ((sync.getIdentity() || {}).orgId !== orgAtStart) return { skipped: 'org-changed' };
  await sync.pushDigest({
    settings,
    from: prep.from,
    to: prep.to,
    window: prep.windowLabel || window,
    digest: gen.data,
    model: `${prep.model || 'claude'} (manager CLI)`,
  });
  cli.cleanupScratchTranscripts();
  return { generated: true, covered: (prep.coveredMemberIds || []).length };
}

/**
 * One member's 1:1 prep card. The server chooses WHOSE — it knows the roster and
 * who this manager may see, and a device that named a member would be choosing
 * its own scope.
 */
async function generatePrep({ settings, from, window }) {
  const orgAtStart = (sync.getIdentity() || {}).orgId;
  const prep = await sync.fetchPrepEvidence({ settings, from, window });
  if (!prep || prep.status !== 'ok') {
    return { skipped: (prep && (prep.status || prep.reason)) || 'no-evidence' };
  }
  const gen = await cli.runJson(prep.prompt, prep.model, PREP_TIMEOUT_MS);
  if (gen.error) return { error: gen.error };
  if (!gen.data || typeof gen.data !== 'object') return { error: 'not-an-object' };

  // The card assesses an OLD-org member — a switch mid-generation must drop
  // it, never sign it into the new org.
  if ((sync.getIdentity() || {}).orgId !== orgAtStart) return { skipped: 'org-changed' };
  await sync.pushPrep({
    settings,
    memberId: prep.memberId,
    from: prep.from,
    to: prep.to,
    window: prep.windowLabel || window,
    prep: gen.data,
    model: `${prep.model || 'claude'} (manager CLI)`,
  });
  cli.cleanupScratchTranscripts();
  return { generated: true, memberId: prep.memberId };
}

/**
 * Proactive entry point, called on each refresh tick.
 *
 * Gates in order: not already running, member is idle, there is new work to
 * cover, and enough time has passed since the last step. Then it generates ONE
 * report window per call, rotating through them — so a sweep is many short
 * independent steps rather than one long batch that a sleep would kill.
 *
 * After the member's own windows, a manager device spends a step on the team
 * digest. That is deliberately last: a manager's own report is cheap and fast,
 * the digest is neither.
 */
async function refreshReports({ settings, lastActivityMs } = {}) {
  if (inFlight) return { skipped: 'in-flight' };
  const now = Date.now();
  const activity = typeof lastActivityMs === 'number' ? lastActivityMs : 0;

  if (activity && now - activity < IDLE_GAP_MS) {
    // Working right now. Skipping entirely meant a manager reading in the
    // afternoon saw the morning's last pause — so Today stays fresh on a slow
    // cadence instead. The server answers up_to_date when nothing new has
    // synced since the last run, so a quiet stretch costs one round-trip.
    if (now - lastActiveRefreshAt < ACTIVE_REFRESH_GAP_MS) return { skipped: 'active' };
    const today = reportWindows().find((w) => w.label === 'Today');
    inFlight = true;
    lastStepAt = now;
    lastActiveRefreshAt = now;
    try {
      const r = await generateReportForWindow({ settings, from: today.from, window: today.label });
      const outcome = r && r.report ? 'ok' : r && r.error ? `err:${r.error}` : (r && r.skipped) || 'none';
      lastStatus = { at: now, window: today.label, outcome };
      return { window: today.label, generated: !!(r && r.report) };
    } catch (e) {
      lastStatus = { at: now, window: today.label, outcome: `err:${e && e.message ? e.message : e}` };
      return { skipped: `error:${e && e.message ? e.message : e}` };
    } finally {
      inFlight = false;
    }
  }
  if (now - lastStepAt < PER_WINDOW_GAP_MS) return { skipped: 'paced' };

  const windows = reportWindows();
  const sweepDone = activity && activity <= coveredActivityMs;

  // The member's windows come first; once they're all covered for this level of
  // activity, the remaining ticks go to the digest.
  if (!sweepDone) {
    const w = windows[windowCursor];
    windowCursor += 1;
    if (windowCursor >= windows.length) {
      windowCursor = 0;
      coveredActivityMs = activity;
    }
    inFlight = true;
    lastStepAt = now;
    try {
      const r = await generateReportForWindow({ settings, from: w.from, window: w.label });
      const outcome = r && r.report ? 'ok' : r && r.error ? `err:${r.error}` : (r && r.skipped) || 'none';
      lastStatus = { at: now, window: w.label, outcome };
      return { window: w.label, generated: !!(r && r.report) };
    } catch (e) {
      lastStatus = { at: now, window: w.label, outcome: `err:${e && e.message ? e.message : e}` };
      return { skipped: `error:${e && e.message ? e.message : e}` };
    } finally {
      inFlight = false;
    }
  }

  if (!(await isManagerAccount(settings))) return { skipped: 'not-a-manager' };

  // The digest first — it is what the manager reads. Prep cards fill in after.
  if (now - lastDigestAt < DIGEST_GAP_MS) {
    if (now - lastPrepAt < PREP_GAP_MS) return { skipped: 'digest-paced' };
    inFlight = true;
    lastStepAt = now;
    lastPrepAt = now;
    try {
      const week = windows[0];
      const r = await generatePrep({ settings, from: week.from, window: week.label });
      const outcome = r && r.generated ? 'ok' : r && r.error ? `err:${r.error}` : (r && r.skipped) || 'none';
      lastStatus = { at: now, window: 'prep', outcome };
      return { window: 'prep', generated: !!(r && r.generated) };
    } catch (e) {
      lastStatus = { at: now, window: 'prep', outcome: `err:${e && e.message ? e.message : e}` };
      return { skipped: `error:${e && e.message ? e.message : e}` };
    } finally {
      inFlight = false;
    }
  }

  inFlight = true;
  lastStepAt = now;
  lastDigestAt = now;
  try {
    const week = windows[0];
    const r = await generateDigest({ settings, from: week.from, window: week.label });
    const outcome = r && r.generated ? 'ok' : r && r.error ? `err:${r.error}` : (r && r.skipped) || 'none';
    lastStatus = { at: now, window: `digest:${week.label}`, outcome };
    return { window: 'digest', generated: !!(r && r.generated) };
  } catch (e) {
    lastStatus = { at: now, window: 'digest', outcome: `err:${e && e.message ? e.message : e}` };
    return { skipped: `error:${e && e.message ? e.message : e}` };
  } finally {
    inFlight = false;
  }
}

/**
 * On-demand generation for the member's own report — no idle gate, because they
 * asked for it. Shares the in-flight lock with the proactive loop.
 */
async function generateNow({ settings, from, window } = {}) {
  if (inFlight) return { error: 'busy' };
  inFlight = true;
  try {
    return await generateReportForWindow({
      settings,
      from: from || mondayThisWeekDate().toISOString(),
      window: window || 'This Week',
    });
  } finally {
    inFlight = false;
  }
}

/** Generator health for the heartbeat — same shape story-gen reports. */
function getStatus() {
  return {
    binary: cli.available() ? 'found' : 'missing',
    lastAt: lastStatus.at,
    lastWindow: lastStatus.window,
    lastOutcome: lastStatus.outcome,
  };
}

module.exports = { init, reset, refreshReports, generateNow, getStatus };
