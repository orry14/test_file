'use strict';

// Naming and narration on the MEMBER'S OWN Claude — no API key anywhere.
// Sessions and agent runs without native Claude Code titles get a readable name
// AND a summary; sessions Claude Code DID name still get a summary (the native
// title is left alone). The summary is grounded in what was actually DONE (files,
// commands, tools parsed from the session) and leads with the most recent work,
// because these sessions run for hours and a name from the first prompt goes
// stale — the card, the feed and the report evidence all read this one field.
// - One BATCHED call per refresh through the local `claude` CLI, cached forever.
// - The run happens in the CLI scratch cwd, which dataReader.cjs excludes, so
//   these tokens never land in the member's own sessions or totals. That's why
//   there is no overhead ledger to maintain any more — the old API path DID show
//   up as billable spend, this one doesn't.
// - No Claude CLI on the machine -> silently does nothing (local fallback
//   titles remain).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cli = require('./claude-cli.cjs');
const { redact } = require('./redact.cjs');

// Fast + cheap for titles and live lines; narration gets the default model.
const FAST_MODEL = 'haiku';
const MAX_BATCH = 20;
const THROTTLE_MS = 2 * 60 * 1000;
// A full batch measured 67s on a real backlog — the 90s CLI default left no
// headroom, and a killed batch saves nothing, forever. Same ceiling class as
// the digest timeout: the budget is part of the format.
const BATCH_TIMEOUT_MS = 4 * 60 * 1000;

let dataDir = null;
let lastRun = 0;
let inFlight = false;

function init(userDataPath) { dataDir = userDataPath; }
function cachePath() { return path.join(dataDir, 'title-cache.json'); }

function readCache() {
  try { return JSON.parse(fs.readFileSync(cachePath(), 'utf8')); } catch { return { entries: {}, overhead: { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 } }; }
}
function writeCache(cache) { fs.writeFileSync(cachePath(), JSON.stringify(cache, null, 2)); }

function normalizeCache(cache) {
  if (!cache.entries) cache = { entries: cache, overhead: { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 } };
  cache.overhead = cache.overhead || { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  cache.narratives = cache.narratives || {};
  cache.live = cache.live || {};
  return cache;
}

// Count calls only. Tokens and cost stay at whatever the old API path recorded:
// CLI runs bill the member's subscription, not us, and are already excluded from
// their metrics by the scratch-cwd rule.
function trackUsage(cache) {
  cache.overhead.calls += 1;
}

// Model prose opens lowercase in active tense ("wired the toggle", "researched
// the API"), which reads as unfinished on a card. Capitalise the first character
// deterministically — the model is inconsistent about it. No-op on punctuation
// or a redaction placeholder.
function capitalize(s) {
  const t = String(s || '');
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

// Chronological work items for a session (same ordering the UI uses).
function chronoSubtasks(session) {
  return [...(session.subtasks || [])].sort((a, b) => (a.ts || '').localeCompare(b.ts || ''));
}

function sessionHash(session) {
  const chrono = chronoSubtasks(session);
  const src = 'v3|' + JSON.stringify(chrono.map((st) => [st.label, st.requests, st.actions ? Object.values(st.actions.tools || {}).reduce((a, b) => a + b, 0) : 0]))
    + '|' + (session.agentRuns || []).length;
  return crypto.createHash('sha256').update(src).digest('hex').slice(0, 16);
}

// Cached narrative for a session, or null if absent/stale.
function getNarrative(session) {
  const cache = normalizeCache(readCache());
  const n = cache.narratives[session.id];
  if (n && n.hash === sessionHash(session)) return { overview: n.overview, reviewSummary: n.reviewSummary || '', tokenStory: n.tokenStory || '', steps: n.steps };
  return null;
}

// Apply cached narratives onto sessions (sync, no network).
function applyNarratives(sessions) {
  for (const s of sessions) {
    const n = getNarrative(s);
    if (n) s.narrative = n;
  }
  return sessions;
}

// On-demand: write a verbose narrative for ONE session (title + timeline lines).
// One Haiku call; cached by content hash; usage tracked as overhead.
async function narrateSession(session, settings) {
  if (!cli.available()) return { error: 'no-claude-cli' };
  if (cli.limited()) return { error: 'claude-limit' };
  const cached = getNarrative(session);
  if (cached) return { narrative: cached, cached: true };

  const chrono = chronoSubtasks(session);
  const min = (a, b) => (a && b ? Math.round((new Date(b) - new Date(a)) / 60000) : null);
  const payload = {
    developer: devName(settings) || undefined,
    title: session.title,
    project: session.project,
    opening: (session.description || session.seedText || '').slice(0, 500),
    totalCostUsd: Number(session.cost.toFixed(2)),
    totalDurationMin: min(session.firstTs, session.lastTs),
    models: (session.models || []).map((m) => m.name),
    steps: chrono.map((st, i) => ({
      at: st.ts, prompt: st.label.slice(0, 200),
      requests: st.requests,
      costUsd: Number(st.cost.toFixed(2)),
      shareOfSessionPct: session.cost > 0 ? Math.round((st.cost / session.cost) * 100) : 0,
      durationMin: min(st.ts, st.lastTs),
      idleBeforeMin: i > 0 ? min(chrono[i - 1].lastTs || chrono[i - 1].ts, st.ts) : 0,
      // Token composition hints: output-heavy = generating new work;
      // cacheRead-heavy = re-reading a large context (often grinding/debugging).
      outputKTok: Math.round((st.output || 0) / 1000),
      contextRereadKTok: Math.round((st.cacheRead || 0) / 1000),
      did: st.actions ? {
        tools: st.actions.tools,
        filesTouched: st.actions.files,
        commands: st.actions.cmds,
        agentsSpawned: st.actions.agents,
      } : undefined,
    })),
    agentRuns: (session.agentRuns || []).slice(0, 10).map((r) => ({ title: (r.title || '').slice(0, 100), costUsd: Number(r.cost.toFixed(2)) })),
  };

  const cache = normalizeCache(readCache());
  try {
    const prompt =
            'Below is a Claude Code work session: the opening request, then the developer\'s prompts in chronological order, each with cost, share of total spend, duration, pacing gaps, token composition (output = generating new work; contextReread = re-reading large context, often debugging or grinding), what was actually done (files, commands, agents), and delegated agent runs.\n\n' +
            'You are writing CODE-REVIEW COMMENTARY on this work session — annotations that let a reviewer (or an AI manager) understand what the developer did and why, WITHOUT reading the diff. If a "developer" name is provided in the data, refer to them by that name instead of "the developer". Think of it as the narration a thoughtful engineer leaves so a teammate can review their work. Ground every claim in the "did" data (files, commands, agents); never invent specifics. Four parts:\n' +
            '"overview" — 3-5 sentences with the real arc: what they set out to build, how the work unfolded, the turning points (pivots, failures, rescues), and where it landed. Name concrete things (features, files, deliverables). Active past tense about the developer.\n' +
            '"reviewSummary" — 2-4 sentences addressed to a REVIEWER: what changed in this session, which files/areas carry the substance, what a reviewer should scrutinize or verify, and any risk or loose end worth a second look. Practical and specific.\n' +
            '"tokenStory" — 2-3 sentences on WHERE THE TOKENS WENT and what the burn pattern reveals: which step(s) dominated spend and why, whether the expensive parts were generation (output-heavy), long-context grinding (contextReread-heavy), or delegation, and whether spend matched value ("the $27 report-generation loop" beats "high cost"). Use shareOfSessionPct + composition; cite real dollar amounts for the big items.\n' +
            '"steps" — one review comment per step, SAME ORDER and SAME COUNT as the steps array. Each reads like an inline review note: state plainly what was done (from the did data), and where useful add the reviewer-relevant "why it matters" or "worth checking". Concise but concrete — 1-2 sentences. Connect causally where the data supports it ("After the packaged build failed silently, traced it to a deleted package.json"). Interpret prompts, never quote them.\n' +
            'Respond with ONLY JSON: {"overview": "...", "reviewSummary": "...", "tokenStory": "...", "steps": ["...", ...]}\n\n' +
            JSON.stringify(payload);
    const r = await cli.runJson(prompt);
    if (r.error) throw new Error(`narrator: ${r.error}`);
    trackUsage(cache);
    const parsed = r.data || {};
    const narrative = {
      overview: capitalize(String(parsed.overview || '').slice(0, 1200)),
      reviewSummary: capitalize(String(parsed.reviewSummary || '').slice(0, 900)),
      tokenStory: capitalize(String(parsed.tokenStory || '').slice(0, 700)),
      steps: Array.isArray(parsed.steps) ? parsed.steps.map((x) => capitalize(String(x).slice(0, 350))) : [],
    };
    cache.narratives[session.id] = { ...narrative, hash: sessionHash(session), at: new Date().toISOString() };
    writeCache(cache);
    return { narrative };
  } catch (e) {
    writeCache(cache); // persist overhead even on parse failures
    return { error: String(e.message || e) };
  }
}

// Apply cached AI titles/summaries to sessions AND their nested agent runs.
//
// `s.aiSummary` is set independently of the local-display `s.description`
// fallback below — it's the only field sync.cjs is allowed to send off this
// machine as a session's description. `s.description` here is dataReader's
// raw-prompt-derived text (kept for on-screen display only) and must never
// leave the machine as-is.
function applyTitles(sessions) {
  const cache = normalizeCache(readCache());
  const e = cache.entries;
  for (const s of sessions) {
    if ((s.needsTitle || e[s.id]?.prompts !== undefined) && e[s.id]) {
      if (e[s.id].title) { s.title = e[s.id].title; s.titleSource = 'haiku'; }
      if (e[s.id].summary) {
        s.aiSummary = e[s.id].summary;
        if (!s.description) s.description = e[s.id].summary;
      }
    }
    for (const run of s.agentRuns || []) {
      if (run.needsTitle && e[run.id] && e[run.id].title) {
        run.title = e[run.id].title;
        run.titleSource = 'haiku';
      }
    }
  }
  return sessions;
}

// ---------------------------------------------------------------------------
// Workbench session titles.
//
// Claude Code names a session only once its own async titling has run —
// measured here, 38 of 67, and NOT simply by size (there are unnamed sessions
// of 150 and 400 messages). Its phrasing is not written to disk anywhere we can
// read, so the gap cannot be borrowed; the rest fall back to their opening
// words, which is why a list of them reads nothing like /resume.
//
// They are the same sessions the Feed already names, so they use the same cache
// and the same batched call. The cache is keyed by session id, which both
// surfaces share — note it currently holds almost only `agent-*` sub-runs
// (714 of 715 measured), because until now nothing asked it for a top-level
// name. A session Claude Code HAS named is left alone: matching /resume matters
// more than titling it ourselves.
// ---------------------------------------------------------------------------

function applyWorkbenchTitles(rows) {
  const e = normalizeCache(readCache()).entries;
  for (const r of rows) {
    if (!r.renamed && e[r.id] && e[r.id].title) {
      r.title = e[r.id].title;
      r.titleSource = 'haiku';
    }
  }
  return rows;
}

/** Shape untitled rows as sessions so `candidates()` accepts them unchanged. */
function workbenchCandidates(rows) {
  return rows
    .filter((r) => !r.renamed && !r.titleSource && r.seed)
    .map((r) => ({
      id: r.id,
      needsTitle: true,
      agentKind: 'main',
      project: r.projectName || '',
      prompts: 0,
      seedText: r.seed,
      subtasks: [],
      agentRuns: [],
    }));
}

function getOverhead() {
  return normalizeCache(readCache()).overhead;
}

function apiKey(settings) {
  return (settings && settings.titling && settings.titling.apiKey) || process.env.ANTHROPIC_API_KEY || '';
}

// A long session drifts away from whatever it opened with. The title was
// written once, from the first prompt, and then never revisited — so a sitting
// that started on parity and spent six hours elsewhere still announced parity.
// Re-title once a session has roughly doubled in prompts since it was named.
const RETITLE_MIN_PROMPTS = 12;
// Refresh a settled summary once the session has added this many prompts since
// the summary was written. Smaller than the re-title threshold because the card
// headline should track recent work, and this path never re-proposes the native
// title — only the summary is rewritten.
const SUMMARY_REFRESH_PROMPTS = 6;
function outgrewItsTitle(session, entry) {
  const now = session.prompts || 0;
  if (!entry || !entry.title) {
    // Never titled by us. A Claude Code title is a guess from the first prompt;
    // once a sitting is this long it is describing something else.
    return session.titleIsOurs === true && !session.needsTitle && now >= RETITLE_MIN_PROMPTS * 2;
  }
  const then = entry.prompts || 0;
  return now - then >= RETITLE_MIN_PROMPTS && now >= then * 2;
}

// Did-grounded steps for the summary: the prompt plus what was actually DONE,
// so the summary reflects the work and not just the request. Secrets are masked
// before anything reaches the model, because a fallback command slice or a path
// can carry one and the summary it produces is synced off the machine.
function stepsForSummary(session, recent) {
  const chrono = chronoSubtasks(session);
  const red = (t) => redact(String(t || ''));
  const toStep = (st) => ({
    prompt: red(st.label).slice(0, 100),
    did: st.actions ? {
      files: (st.actions.files || []).slice(0, 5).map((f) => red(f).slice(0, 80)),
      commands: (st.actions.cmds || []).slice(0, 4).map((c) => red(c).slice(0, 70)),
      tools: st.actions.tools,
    } : undefined,
  });
  if (!recent) {
    return (chrono.length > 6 ? chrono.slice(0, 6) : chrono).map(toStep);
  }
  // Long/drifted session: the summary must say where it stands NOW. The
  // costliest-only `session.subtasks` can drop the latest work when it was cheap
  // (a rename, a doc edit, a config tweak), so lead with the real chronological
  // tail — the newest sitting's last ~10 steps — and keep the opener for context.
  // Falls back to the costliest tail when a session carries no sitting steps.
  const tail = ((session.sittings || [])[0]?.steps || []).slice(-10);
  const seen = new Set();
  const picked = [];
  for (const st of [chrono[0], ...tail]) {
    if (!st) continue;
    const key = (st.ts || '') + '|' + (st.label || '');
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(st);
  }
  const src = picked.length > 1
    ? picked
    : (chrono.length > 6 ? [chrono[0], ...chrono.slice(-5)] : chrono);
  return src.map(toStep);
}

// Collect sessions + agent runs that need a name AND/OR a summary. A session
// Claude Code already named still needs a DESCRIPTION for the team card, the
// feed and the report evidence — none of which have one today, so all three
// fall back to the frozen opening title. It is summarized WITHOUT proposing a
// title, so the native name (which /resume matches) is left untouched.
function candidates(sessions, entries) {
  const out = [];
  for (const s of sessions) {
    const hasContent = !!(s.seedText || s.description || (s.subtasks || []).length);
    const entry = entries[s.id];
    const stale = outgrewItsTitle(s, entry);
    const wantsTitle = (s.needsTitle || stale) && (stale || !entry);
    // A summary written once, early, freezes on the session's first act while the
    // work moves on — the card then reads like "the first part". Re-summarise
    // (without touching the native title) once the session has grown past the
    // prompt count the current summary covered.
    const summaryStale =
      !!entry?.summary &&
      (s.prompts || 0) - (entry.summaryPrompts ?? entry.prompts ?? 0) >= SUMMARY_REFRESH_PROMPTS;
    const wantsSummary =
      !wantsTitle && (s.agentKind || 'main') === 'main' && (!entry?.summary || summaryStale);
    if (hasContent && (wantsTitle || wantsSummary)) {
      out.push({
        id: s.id, kind: s.agentKind || 'main', project: s.project, prompts: s.prompts || 0,
        needsTitle: wantsTitle,
        ts: s.lastTs || s.firstTs || '',
        opening: redact((s.description || s.seedText || '').slice(0, 350)),
        steps: stepsForSummary(s, stale || wantsSummary),
      });
    }
    for (const run of s.agentRuns || []) {
      if (run.needsTitle && !entries[run.id] && run.seedText) {
        out.push({
          id: run.id, kind: run.kind, project: s.project, prompts: 0,
          needsTitle: true, ts: '', opening: redact(run.seedText.slice(0, 350)), steps: [],
        });
      }
    }
  }
  return out;
}

// Fire-and-forget: one Haiku batch call for names + summaries.
async function refreshTitles(sessions, settings) {
  if (!cli.available() || cli.limited() || inFlight || Date.now() - lastRun < THROTTLE_MS) return { skipped: true };

  const cache = normalizeCache(readCache());
  // Freshest sessions first — the visible card should improve before the backlog.
  const pending = candidates(sessions, cache.entries)
    .sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))
    .slice(0, MAX_BATCH);
  if (!pending.length) return { skipped: true };

  inFlight = true;
  lastRun = Date.now();
  try {
    const prompt =
            'Each item below is a Claude Code work session or agent run: an "opening" request and "steps" — the developer prompts in order, each with "did" (what was ACTUALLY done that step: files edited, commands, tools), parsed from the session. The steps favour the MOST RECENT work. ' +
            'For each item write "summary" — 2-3 plain sentences in active past tense: what the developer built or worked on and, since these sessions run for hours, WHERE IT STANDS NOW, leading with the most recent focus. Ground every claim in the "did" data — name concrete features, files or areas; do not invent specifics and do not quote the prompts. It should read like a teammate glancing at what got done. ' +
            'Also write "title" — a concise 4-8 word name, no trailing period — ONLY for items whose "needsTitle" is true; omit "title" for the rest. ' +
            'No quotes inside any value. ' +
            'Respond with ONLY a JSON object mapping each id to its fields: {"<id>": {"summary": "..."}, "<id2>": {"title": "...", "summary": "..."}}\n\n' +
            JSON.stringify(pending);
    const r = await cli.runJson(prompt, FAST_MODEL, BATCH_TIMEOUT_MS);
    if (r.error) throw new Error(`titler: ${r.error}`);
    trackUsage(cache);
    const parsed = r.data || {};

    let saved = 0;
    for (const c of pending) {
      const v = parsed[c.id];
      if (!v) continue;
      const title = typeof v.title === 'string' ? v.title.trim() : '';
      // Redact again on the way out — the summary is model prose over did-data
      // and this field syncs off the machine.
      const summary = typeof v.summary === 'string' ? capitalize(redact(v.summary.trim()).slice(0, 500)) : '';
      // A stale main session is asked to re-title AND summarise, but the summary
      // is the load-bearing field — the card, feed and report all read it. Haiku
      // routinely returns a summary and no title for a session that already reads
      // fine, so requiring the title discarded the good summary and left the card
      // stuck on the stale opening name. Save whichever came back; the native
      // title stays if none did. Agent runs are title-only — a title-less save
      // would create an entry that blocks their re-title forever, so they still
      // require a title; a summary-only main still requires its summary.
      const isMain = (c.kind || 'main') === 'main';
      const skip = isMain ? (c.needsTitle ? (!title && !summary) : !summary) : !title;
      if (skip) continue;
      const prev = cache.entries[c.id] || {};
      cache.entries[c.id] = {
        ...prev,
        ...(c.needsTitle && title ? { title: title.slice(0, 80) } : {}),
        // Stamp the prompt count this summary covered, so a later pass can tell
        // the session moved on — the shared `prompts` field is overwritten by any
        // save (title too) and cannot serve as a stable summary baseline.
        ...(summary ? { summary, summaryPrompts: c.prompts || 0 } : {}),
        at: new Date().toISOString(),
        prompts: c.prompts || 0,
      };
      saved += 1;
    }
    writeCache(cache);
    return { titled: saved, overhead: cache.overhead };
  } catch (e) {
    writeCache(cache); // still persist the overhead of a failed/parse-error call
    return { error: String(e.message || e) };
  } finally {
    inFlight = false;
  }
}

// ---------------------------------------------------------------------------
// Live sitting summary: a present-tense "what's happening right now" line for
// any sitting with activity in the last 10 minutes. Regenerated whenever the
// sitting's recent content changes (hash), so it develops with the session on
// each 30s refresh. Same overhead ledger — never counted in usage totals.
// ---------------------------------------------------------------------------

const LIVE_WINDOW_MS = 10 * 60 * 1000; // "live" = activity in the last 10 min
const LIVE_GATE_MS = 20 * 1000;        // at most one generation pass per 20s
// A live line is one short sentence — don't let a wedged CLI sit on the refresh
// loop for the full default timeout.
const LIVE_RUN_TIMEOUT_MS = 30 * 1000;
let liveInFlight = false;
let lastLiveRun = 0;

const devName = (settings) => ((settings && settings.developerName) || '').trim();

const liveKey = (session, sitting) => session.id + '|' + sitting.startTs;

function liveHash(sitting) {
  const src = 'live1|' + sitting.requests + '|' + sitting.stepCount + '|' +
    JSON.stringify((sitting.steps || []).slice(-3).map((st) => [st.label.slice(0, 80), st.requests]));
  return crypto.createHash('sha256').update(src).digest('hex').slice(0, 16);
}

// Newest sitting of a session (dataReader sorts sittings newest-first).
const newestSitting = (session) => (session.sittings || [])[0] || null;

// Sync: mark live sittings and attach the latest cached summary (even if the
// hash is stale — yesterday's sentence beats a raw prompt echo until the
// refresh lands).
function applyLiveSummaries(sessions) {
  const cache = normalizeCache(readCache());
  const now = Date.now();
  for (const s of sessions) {
    const si = newestSitting(s);
    if (!si) continue;
    si.live = !!(si.endTs && now - new Date(si.endTs).getTime() < LIVE_WINDOW_MS);
    const entry = cache.live[liveKey(s, si)];
    if (entry && entry.text) {
      si.liveSummary = entry.text;
      si.liveSummaryAt = entry.at;
      si.liveTrail = entry.trail || [];
    }
  }
  return sessions;
}

// Async best-effort: regenerate summaries for live sittings whose content
// moved. STREAMS the text as it is generated — each accumulated chunk is
// handed to `broadcast(channel, payload)` so open windows can paint the
// narration word-by-word instead of waiting for the next 30s poll.
async function refreshLiveSummaries(sessions, settings, broadcast) {
  if (!cli.available() || cli.limited() || liveInFlight || Date.now() - lastLiveRun < LIVE_GATE_MS) return { skipped: true };

  const now = Date.now();
  const cache = normalizeCache(readCache());
  const name = devName(settings);
  const jobs = [];
  for (const s of sessions) {
    if ((s.agentKind || 'main') !== 'main') continue;
    const si = newestSitting(s);
    if (!si || !si.endTs || now - new Date(si.endTs).getTime() > LIVE_WINDOW_MS) continue;
    const entry = cache.live[liveKey(s, si)];
    // Regenerate when content moved OR the developer name changed — a renamed
    // developer must not keep being narrated under the old name.
    if (entry && entry.hash === liveHash(si) && (entry.name || '') === name) continue;
    jobs.push({ s, si });
  }
  if (!jobs.length) return { skipped: true };
  jobs.sort((a, b) => (b.si.endTs || '').localeCompare(a.si.endTs || ''));

  liveInFlight = true;
  lastLiveRun = Date.now();
  const send = typeof broadcast === 'function' ? broadcast : () => {};
  try {
    for (const { s, si } of jobs.slice(0, 1)) {
      const k = liveKey(s, si);
      // The lines the reader has already seen. Without them every generation
      // re-establishes the session from scratch, and a long single-focus
      // sitting becomes fifteen rewordings of one sentence — the trail must
      // read as phases, and only the model can keep it from repeating itself.
      const prevEntry = cache.live[k];
      const previousStatusLines = [
        ...((prevEntry && prevEntry.trail) || []).slice(-2).map((t) => t.text),
        ...(prevEntry && prevEntry.text ? [prevEntry.text] : []),
      ].map((t) => String(t).slice(0, 200));
      const payload = {
        developer: name || undefined,
        project: s.projectName || s.project,
        sessionTitle: s.title,
        minutesSoFar: Math.round((new Date(si.endTs) - new Date(si.startTs)) / 60000),
        costUsdSoFar: Number(si.cost.toFixed(2)),
        previousStatusLines,
        recentPromptsChronological: (si.steps || []).slice(-8).map((st) => ({
          prompt: st.label.slice(0, 160),
          did: st.actions ? {
            files: (st.actions.files || []).slice(0, 5),
            commands: (st.actions.cmds || []).slice(0, 4),
            tools: st.actions.tools,
          } : undefined,
        })),
      };
      const prompt =
              'You are the live status line of a developer-activity monitor. Below is the CURRENT, still-in-progress Claude Code working session: the developer\'s recent prompts in chronological order, each with what was actually done (files, commands, tools).\n\n' +
              'Write 2-3 sentences, present tense, describing what the developer is working on RIGHT NOW and how it is unfolding — end with the most recent work. Ground every claim in the did-data; name real files/features; never quote prompts verbatim. ' +
              'The reader has already read previousStatusLines — write what has ADVANCED since them: do not restate the project, the feature or the mission they already name, and never open with the same words they open with. If the work genuinely has not changed shape, say only the newest concrete step. ' +
              (name ? `Refer to the developer by name — "${name}" (then he/she/they as natural). ` : '') +
              'Max 45 words. Respond with ONLY the sentences — no JSON, no preamble.\n\n' +
              JSON.stringify(payload);
      // The CLI returns the finished line rather than a token stream, so the
      // bubble fills in one step instead of typing itself out. Same delta event
      // either way, so the renderer needs no change.
      const r = await cli.run(prompt, FAST_MODEL, LIVE_RUN_TIMEOUT_MS);
      if (r.error) throw new Error(`live-summary: ${r.error}`);
      trackUsage(cache);
      let text = capitalize((r.text || '').trim().slice(0, 500));
      if (text) send('live:delta', { key: k, sessionId: s.id, startTs: si.startTs, text });
      if (text) {
        // Breadcrumbs: archive the summary being replaced on a ~4-min cadence,
        // so the trail reads as phases of the sitting, not 30s near-duplicates.
        const prev = cache.live[k];
        let trail = (prev && prev.trail) || [];
        if (prev && prev.text && prev.text !== text) {
          const lastAt = trail.length ? new Date(trail[trail.length - 1].at).getTime() : 0;
          if (new Date(prev.at).getTime() - lastAt >= 4 * 60 * 1000) {
            trail = [...trail, { text: prev.text, at: prev.at }].slice(-20);
          }
        }
        cache.live[k] = { hash: liveHash(si), name, text, at: new Date().toISOString(), trail };
      }
      send('live:done', { key: k, sessionId: s.id, startTs: si.startTs, text });
    }
    // Prune live entries older than 7 days — they only matter while a sitting is hot.
    const cutoff = Date.now() - 7 * 24 * 3600e3;
    for (const [k, v] of Object.entries(cache.live)) {
      if (!v.at || new Date(v.at).getTime() < cutoff) delete cache.live[k];
    }
    writeCache(cache);
    return { ok: true };
  } catch (e) {
    try { writeCache(cache); } catch {} // persist overhead even on failures
    return { error: String(e.message || e) };
  } finally {
    liveInFlight = false;
  }
}

module.exports = { init, applyTitles, applyWorkbenchTitles, workbenchCandidates, applyNarratives, narrateSession, refreshTitles, applyLiveSummaries, refreshLiveSummaries, getOverhead, apiKey };
