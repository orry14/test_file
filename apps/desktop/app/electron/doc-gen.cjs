'use strict';

// Project-doc generation on the MEMBER'S OWN Claude — no shared API key.
//
// The docs twin of story-gen.cjs: the server owns the EVIDENCE and the PROMPT
// (and picks WHICH project's PRD or decision log is stalest), this module only
//   1. asks the server what needs doing (or a skip verdict),
//   2. runs `claude -p` locally in the throwaway scratch cwd,
//   3. posts the JSON back for storage.
//
// Same safety properties as the story loop: keys stripped so the run bills the
// subscription, and the scratch cwd keeps the generation out of the member's
// own metrics. Proactive + only-on-new-activity + throttled: the server's
// staleness + cooldown gates answer `up_to_date` for a settled registry, so an
// idle member costs nothing.

const sync = require('./sync.cjs');
const cli = require('./claude-cli.cjs');

// A PRD revision is a few thousand tokens of JSON over a trimmed evidence
// block — the report's budget fits it with room; the 90s CLI default does not.
const RUN_TIMEOUT_MS = 420 * 1000;
// Only generate while the member is idle — never compete with real work.
const IDLE_GAP_MS = 5 * 60 * 1000;
// One doc per step; the server rotates targets, this paces the steps.
const PER_STEP_GAP_MS = 30 * 1000;

let inFlight = false;
let lastStepAt = 0;
let coveredActivityMs = 0; // activity level the server last called settled
let lastStatus = { at: 0, target: '', outcome: 'none' };

function init(userDataPath) {
  cli.init(userDataPath);
}

// Org switch: the covered marker describes the OLD org's registry.
function reset() {
  lastStepAt = 0;
  coveredActivityMs = 0;
  lastStatus = { at: 0, target: '', outcome: 'none' };
}

// Core: one evidence→generate→push round. `opts` may carry projectKey/kind/
// force for the manual path; bare means "server's pick".
async function generateOne({ settings, projectKey, kind, force } = {}) {
  const orgAtStart = (sync.getIdentity() || {}).orgId;
  const prep = await sync.fetchDocEvidence({ settings, projectKey, kind, force });
  if (prep && prep.status === 'up_to_date') return { covered: true };
  if (!prep || prep.status !== 'ok') {
    return { skipped: (prep && (prep.status || prep.reason)) || 'no-evidence' };
  }

  const gen = await cli.runJson(prep.prompt, prep.model, RUN_TIMEOUT_MS);
  if (gen.error) return { error: gen.error, target: `${prep.projectKey}:${prep.kind}` };

  // The CLI runs for minutes; a doc built from the old org's evidence must not
  // be signed into the new one.
  if ((sync.getIdentity() || {}).orgId !== orgAtStart) return { skipped: 'org-changed' };
  const saved = await sync.pushDoc({
    settings,
    projectKey: prep.projectKey,
    kind: prep.kind,
    doc: gen.data,
    model: `${prep.model || 'claude'} (member CLI)`,
  });
  cli.cleanupScratchTranscripts();
  return { pushed: true, target: `${prep.projectKey}:${prep.kind}`, saved };
}

// Proactive entry point — call on each refresh tick. One server-picked doc per
// step; once the server answers up_to_date the loop rests until new activity.
async function refreshDocs({ settings, lastActivityMs } = {}) {
  if (inFlight) return { skipped: 'in-flight' };
  const now = Date.now();
  const activity = typeof lastActivityMs === 'number' ? lastActivityMs : 0;

  if (activity && now - activity < IDLE_GAP_MS) return { skipped: 'active' };
  if (activity && activity <= coveredActivityMs) return { skipped: 'covered' };
  if (now - lastStepAt < PER_STEP_GAP_MS) return { skipped: 'paced' };

  inFlight = true;
  lastStepAt = now;
  try {
    const r = await generateOne({ settings });
    // Nothing to do (fresh docs, or nothing to write one from) — rest until
    // the member does new work, same as the story loop's full-sweep marker.
    if (r && (r.covered || r.skipped === 'insufficient')) coveredActivityMs = activity;
    const outcome = r && r.pushed ? 'ok' : r && r.error ? `err:${r.error}` : r && r.covered ? 'covered' : (r && r.skipped) || 'none';
    lastStatus = { at: now, target: (r && r.target) || '', outcome };
    return { generated: !!(r && r.pushed), target: (r && r.target) || '' };
  } catch (e) {
    lastStatus = { at: now, target: '', outcome: `err:${e && e.message ? e.message : e}` };
    return { skipped: `error:${e && e.message ? e.message : e}` };
  } finally {
    inFlight = false;
  }
}

// On-demand entry point — the "Refresh docs" button on the member's OWN
// machine. No idle/pacing gate; force asks the server to skip the age cooldown
// (staleness and membership still hold server-side).
async function generateNow({ settings, projectKey, kind } = {}) {
  if (inFlight) return { error: 'busy' };
  inFlight = true;
  try {
    return await generateOne({ settings, projectKey, kind, force: true });
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  } finally {
    inFlight = false;
  }
}

// Generator health for the heartbeat — same shape as story-gen's.
function getStatus() {
  return {
    binary: cli.available() ? 'found' : 'missing',
    lastAt: lastStatus.at,
    lastTarget: lastStatus.target,
    lastOutcome: lastStatus.outcome,
  };
}

module.exports = { init, reset, refreshDocs, generateNow, getStatus };
