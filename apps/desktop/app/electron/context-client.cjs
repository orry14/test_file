'use strict';

/**
 * The desktop's read path onto Ropeteam project context.
 *
 * Deliberately thin. It owns exactly two things — SHAPE and SIZE — and delegates
 * everything else:
 *
 *   · transport   → sync.cjs (`fetchProjectDocs` → makeEnvelope → postSigned),
 *                   so every read rides the device signature and the Step 1
 *                   FIFO. No new sequence counter exists here, and none may:
 *                   `seq` is allocated in exactly one place, nextSeq() in
 *                   sync.cjs, and a second allocator would reintroduce the
 *                   409 race that step closed.
 *   · identity    → the enrolled device. Nothing in this file takes a memberId,
 *                   an orgId or a token, because the server derives the actor
 *                   from the envelope signature and would ignore them anyway.
 *   · authority   → DocService.assertReadable on the server: org staff, the
 *                   project's own roster, or a teammate of someone on it. This
 *                   file cannot widen that and does not try.
 *
 * Fails closed: every path returns `{ ok: false, error }` rather than throwing,
 * and an unreadable project is reported as such rather than as an empty result —
 * "you may not see this" and "there is nothing here" must never look alike.
 */

const sync = require('./sync.cjs');
const store = require('./store.cjs');

// ── size discipline ─────────────────────────────────────────────────────────
// A decision log holds up to 300 entries (MAX_ENTRIES in doc.service.ts), each
// up to 120 chars of title and 600 of detail — ~200KB if handed over whole.
// These bounds are set against what the server actually stores, not guessed.
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;
const TITLE_MAX = 120; // matches ENTRY_TITLE_MAX server-side
const DETAIL_MAX = 400; // below the server's 600 — enough to judge, not to quote
const MAX_SESSION_IDS = 3;
// The PRD is six server-owned sections, each up to 4000 chars stored — 24KB if
// handed over whole. An orientation read wants the shape of the project, not
// the document, so each section is clipped hard and the caller is told it was.
const SECTION_MAX = 500;
/** Decision titles shown alongside the PRD as a teaser, newest first. */
const CONTEXT_DECISION_PEEK = 3;
/** Collision pairs kept. The server caps at 10; the client does not take its
 *  word for it — every other field here is bounded locally too. */
/** Discovery listings are a menu, not a directory dump. */
const MAX_PROJECTS = 60;
const MAX_OVERLAP_PAIRS = 10;
/** Commits shown. A recent-activity list, not a history browser. */
const MAX_COMMITS = 25;
/** Shared paths named per pair, and how long a path may be. */
const MAX_OVERLAP_FILES = 20;
const PATH_MAX = 200;

const clampInt = (v, lo, hi, dflt) => {
  const n = typeof v === 'number' ? Math.floor(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

const trim = (s, max) => {
  const t = typeof s === 'string' ? s.trim() : '';
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** Words of a string, lowercased. */
const wordsOf = (s) => String(s || '').toLowerCase().match(/[a-z0-9_.-]+/g) || [];

/** Shortest needle worth matching inside a longer word. */
const STEM_MIN = 4;

/**
 * Does this entry match the caller's filter?
 *
 * Token-scoped containment: a query token matches a word that CONTAINS it, so
 * "auth" finds "OAuth" and "token" finds "tokens". Multiple tokens are OR'd —
 * a two-word query should widen rather than collapse to nothing.
 *
 * Deliberately NOT fuzzy. Two looser rules were measured against the real
 * corpus and both were worse: plain substring over the whole entry is what this
 * replaces, and bidirectional containment matched "authentication" to the word
 * "then" (auTHENtication) — a false positive a reader cannot explain.
 *
 * KNOWN LIMITATION, and it is a real one: this is lexical, so "authentication"
 * does not find a decision phrased as "OAuth" or "sign-in". The empty result
 * says how many decisions exist and suggests broadening, and the tool
 * description points at the unfiltered call — measured, Claude recovers by
 * re-asking without the filter. Semantic matching belongs to a later step, not
 * to a vertical slice.
 */
const matches = (entry, q) => {
  if (!q) return true;
  const needles = wordsOf(q);
  if (!needles.length) return true;
  const hay = [...wordsOf(entry.title), ...wordsOf(entry.detail)];
  return needles.some((n) =>
    hay.some((w) => (w === n ? true : n.length >= STEM_MIN && w.includes(n))),
  );
};

/**
 * The project's decision log, newest first, filtered and bounded.
 *
 * `query` filters CLIENT-SIDE on purpose: the server's doc-cached route takes a
 * projectKey and nothing else, and inventing a search parameter would mean
 * touching the API, which this slice deliberately does not do. The whole log is
 * already in hand once the document is fetched, so filtering here costs nothing
 * and keeps the change to the desktop.
 */
/**
 * One signed round trip to the EXISTING /doc-cached route, normalized.
 *
 * Both tools share it because the route already returns the PRD and the
 * decision log together: fetching twice would spend two envelopes (and two
 * slots in the Step 1 FIFO) to re-read the same document.
 */
async function fetchDocs(projectKey, settings) {
  const cfg = settings || store.getSettings();
  let res;
  try {
    res = await sync.fetchProjectDocs({ settings: cfg, projectKey });
  } catch (e) {
    // The server's own words when it sent them — "This project is not visible
    // to you." reads very differently from a network failure, and the caller
    // must be able to tell them apart.
    const message = String((e && e.message) || e);
    const denied = /not visible to you|forbidden|403/i.test(message);
    const missing = /unknown project|not found|404/i.test(message);
    return {
      ok: false,
      code: denied ? 'forbidden' : missing ? 'not_found' : 'api_error',
      error: message,
    };
  }
  // sync.fetchProjectDocs unwraps {success,data}; an { error } body means the
  // transport declined before it ever reached the server.
  if (!res || res.error) {
    return { ok: false, code: 'unavailable', error: String((res && res.error) || 'No response.') };
  }
  return { ok: true, res };
}

/** Shape the decisions half of a /doc-cached response. Pure — no I/O. */
function shapeDecisions(res, key, { query, limit, offset } = {}) {
  const doc = res.decisions || null;
  const all = Array.isArray(doc && doc.entries) ? doc.entries : [];
  // Stored oldest-first (append-only); a reader wants the recent thinking first.
  const ordered = [...all].reverse();
  const filtered = ordered.filter((e) => matches(e, query));

  const take = clampInt(limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const from = clampInt(offset, 0, Number.MAX_SAFE_INTEGER, 0);
  const page = filtered.slice(from, from + take);

  return {
    ok: true,
    projectKey: doc ? doc.projectKey : key,
    projectName: doc ? doc.projectName : key,
    // Provenance the caller must be able to show: this is an AI-maintained
    // document, and `draft` means no human has signed off on this revision.
    revision: doc ? doc.rev : 0,
    status: doc ? doc.status : null,
    updatedAt: doc ? doc.updatedAt : null,
    stale: Boolean(doc && doc.stale),
    total: filtered.length,
    totalUnfiltered: all.length,
    returned: page.length,
    offset: from,
    hasMore: from + page.length < filtered.length,
    entries: page.map((e) => ({
      date: typeof e.date === 'string' ? e.date : '',
      title: trim(e.title, TITLE_MAX),
      detail: trim(e.detail, DETAIL_MAX),
      sessionIds: Array.isArray(e.sessionIds) ? e.sessionIds.slice(0, MAX_SESSION_IDS) : [],
    })),
  };
}

async function getProjectDecisions({ projectKey, query, limit, offset, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };
  const fetched = await fetchDocs(key, settings);
  if (!fetched.ok) return fetched;
  return shapeDecisions(fetched.res, key, { query, limit, offset });
}

/**
 * The orientation read: what a newcomer needs before touching the project.
 *
 * Same single /doc-cached call as getProjectDecisions, same door — this reads
 * the PRD half that the decisions tool discards, plus enough of the decision
 * log to say whether one exists and what is in it lately. It is a SUMMARY by
 * construction: sections are clipped, decisions are counted rather than listed,
 * and the caller is told when it clipped.
 */
/** Shape the PRD half of a /doc-cached response. Pure — no I/O. */
function shapeContext(res, key) {
  const { prd, decisions } = res;

  const sections = Array.isArray(prd && prd.sections) ? prd.sections : [];
  let clipped = false;
  const kept = sections
    .filter((sec) => typeof sec.body === 'string' && sec.body.trim())
    .map((sec) => {
      const body = trim(sec.body, SECTION_MAX);
      if (body.length < String(sec.body).trim().length) clipped = true;
      return { key: sec.key, title: sec.title, body };
    });

  const entries = Array.isArray(decisions && decisions.entries) ? decisions.entries : [];
  // Stored append-only (oldest first); the recent thinking is what orients.
  const recent = [...entries]
    .reverse()
    .slice(0, CONTEXT_DECISION_PEEK)
    .map((e) => ({ date: typeof e.date === 'string' ? e.date : '', title: trim(e.title, TITLE_MAX) }));

  const changeNotes = Array.isArray(prd && prd.changeNotes) ? prd.changeNotes : [];

  return {
    ok: true,
    projectKey: (prd && prd.projectKey) || (decisions && decisions.projectKey) || key,
    projectName: (prd && prd.projectName) || (decisions && decisions.projectName) || key,
    prd: prd
      ? {
          rev: prd.rev,
          status: prd.status,
          updatedAt: prd.updatedAt,
          stale: Boolean(prd.stale),
          // Which machine wrote it — a member's own CLI, or the server sweep.
          source: prd.source,
          lastChangeNote: trim(changeNotes[changeNotes.length - 1], 200) || undefined,
          sections: kept,
          sectionsClipped: clipped,
        }
      : null,
    decisions: {
      count: entries.length,
      rev: decisions ? decisions.rev : 0,
      updatedAt: decisions ? decisions.updatedAt : null,
      stale: Boolean(decisions && decisions.stale),
      recent,
    },
  };
}

async function getProjectContext({ projectKey, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };
  const fetched = await fetchDocs(key, settings);
  if (!fetched.ok) return fetched;
  return shapeContext(fetched.res, key);
}

/**
 * Who has edited a path on a project.
 *
 * A different route from the doc pair (`/who-knows-device`), so it does not
 * share fetchDocs — but the same transport, the same signature and the same
 * FIFO. Returns counts and recency; the server never sends anyone's file list.
 */
async function getPathKnowledge({ projectKey, path, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  const p = typeof path === 'string' ? path.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };
  if (!p) return { ok: false, error: 'A path is required.', code: 'bad_request' };
  // Refused here rather than sent: a path escaping the repo is never a real
  // question, and spending a signed envelope on it is waste.
  if (p.startsWith('/') || p.includes('..') || p.length > 400) {
    return {
      ok: false,
      code: 'bad_request',
      error: 'Use a repo-relative path, e.g. "src/auth/oauth.ts".',
    };
  }

  const cfg = settings || store.getSettings();
  let res;
  try {
    res = await sync.whoKnows({ settings: cfg, projectKey: key, path: p });
  } catch (e) {
    const message = String((e && e.message) || e);
    const denied = /not visible to you|forbidden|403/i.test(message);
    const missing = /unknown project|not found|404/i.test(message);
    return {
      ok: false,
      code: denied ? 'forbidden' : missing ? 'not_found' : 'api_error',
      error: message,
    };
  }
  if (!res || res.error) {
    return { ok: false, code: 'unavailable', error: String((res && res.error) || 'No response.') };
  }

  const people = Array.isArray(res.people) ? res.people : [];
  return {
    ok: true,
    projectKey: res.projectKey || key,
    projectName: res.projectName || key,
    path: res.path || p,
    // False when the org never turned on work detail — "no data", not "no access".
    available: res.available !== false,
    people: people.map((x) => ({
      name: trim(x.name, 80),
      sessionCount: typeof x.sessionCount === 'number' ? x.sessionCount : 0,
      lastTouchedAt: typeof x.lastTouchedAt === 'string' ? x.lastTouchedAt : '',
      sampleSessionIds: Array.isArray(x.sampleSessionIds)
        ? x.sampleSessionIds.slice(0, MAX_SESSION_IDS)
        : [],
    })),
  };
}

/**
 * Which projects this member may read, and which they may only ask about.
 *
 * The shaping here is deliberately narrow. The server already returns nothing
 * but identity and a head-count, and this re-clips it anyway, because the whole
 * value of the discovery tier is that it cannot become a context leak by
 * accident — a field added server-side later should not start flowing to the
 * model just because nobody thought about it here.
 */
async function getProjectList({ settings } = {}) {
  const cfg = settings || store.getSettings();
  let res;
  try {
    res = await sync.projectList({ settings: cfg });
  } catch (e) {
    const message = String((e && e.message) || e);
    return { ok: false, code: /403|forbidden/i.test(message) ? 'forbidden' : 'api_error', error: message };
  }
  if (!res || res.error) {
    return { ok: false, code: 'unavailable', error: String((res && res.error) || 'No response.') };
  }
  const shape = (list) =>
    (Array.isArray(list) ? list : []).slice(0, MAX_PROJECTS).map((p) => ({
      key: trim(p.key, 200),
      name: trim(p.name, 200),
      memberCount: typeof p.memberCount === 'number' ? p.memberCount : 0,
      via: typeof p.via === 'string' ? p.via : 'member',
      requestable: p.requestable === true,
      accessStatus: typeof p.accessStatus === 'string' ? p.accessStatus : undefined,
      lastActiveAt: typeof p.lastActiveAt === 'string' ? p.lastActiveAt : '',
    }));
  return { ok: true, mine: shape(res.mine), discoverable: shape(res.discoverable) };
}

/** Ask a discoverable project for access, as this device's member. */
async function requestProjectAccess({ projectKey, note, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };
  const cfg = settings || store.getSettings();
  let res;
  try {
    res = await sync.requestProjectAccess({ settings: cfg, projectKey: key, note });
  } catch (e) {
    const message = String((e && e.message) || e);
    const denied = /revoked|forbidden|403/i.test(message);
    const missing = /unknown project|not found|404/i.test(message);
    return {
      ok: false,
      code: denied ? 'forbidden' : missing ? 'not_found' : 'api_error',
      error: message,
    };
  }
  if (!res || res.error) {
    return { ok: false, code: 'unavailable', error: String((res && res.error) || 'No response.') };
  }
  return { ok: true, projectKey: trim(res.projectKey || key, 200), status: trim(res.status || '', 40) };
}


/**
 * The change picture — commits landed plus work in flight, shaped and capped.
 *
 * The in-flight rows are COUNTS with no paths by server design; this layer
 * re-clips everything anyway so a server-side field added later cannot start
 * flowing to the model unreviewed — the same posture as getProjectList.
 */
async function getRecentChanges({ projectKey, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };
  const cfg = settings || store.getSettings();
  let res;
  try {
    res = await sync.projectChanges({ settings: cfg, projectKey: key });
  } catch (e) {
    const message = String((e && e.message) || e);
    const denied = /not visible to you|revoked|forbidden|403/i.test(message);
    const missing = /unknown project|not found|404/i.test(message);
    return { ok: false, code: denied ? 'forbidden' : missing ? 'not_found' : 'api_error', error: message };
  }
  if (!res || res.error) {
    return { ok: false, code: 'unavailable', error: String((res && res.error) || 'No response.') };
  }
  return {
    ok: true,
    projectKey: res.projectKey || key,
    projectName: res.projectName || key,
    workDetail: res.workDetail === true,
    commits: (Array.isArray(res.commits) ? res.commits : [])
      .slice(0, MAX_COMMITS)
      .filter((c) => typeof c.sha === 'string' && /^[0-9a-f]{40}$/.test(c.sha))
      .map((c) => ({
        sha: c.sha,
        at: typeof c.at === 'string' ? c.at : '',
        branch: trim(c.branch, 120) || undefined,
        memberName: trim(c.memberName, 80),
        sessionTitle: trim(c.sessionTitle, 120) || undefined,
      })),
    inProgress: (Array.isArray(res.inProgress) ? res.inProgress : []).slice(0, 15).map((w) => ({
      memberName: trim(w.memberName, 80),
      sessionTitle: trim(w.sessionTitle, 120) || undefined,
      files: Number.isFinite(w.files) ? w.files : 0,
      added: Number.isFinite(w.added) ? w.added : 0,
      removed: Number.isFinite(w.removed) ? w.removed : 0,
      at: typeof w.at === 'string' ? w.at : '',
    })),
  };
}

/** Feature/member attribution, shaped. Grades pass through a whitelist only. */
async function getWorkAttribution({ projectKey, feature, member, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };
  const f = typeof feature === 'string' ? feature.trim().slice(0, 200) : '';
  const m = typeof member === 'string' ? member.trim().slice(0, 120) : '';
  if (!f && !m) {
    return { ok: false, code: 'bad_request', error: 'Ask about a feature, a person, or both.' };
  }
  const cfg = settings || store.getSettings();
  let res;
  try {
    res = await sync.workAttribution({ settings: cfg, projectKey: key, feature: f || undefined, member: m || undefined });
  } catch (e) {
    const message = String((e && e.message) || e);
    const denied = /not visible to you|revoked|forbidden|403/i.test(message);
    const missing = /unknown project|not found|404/i.test(message);
    return { ok: false, code: denied ? 'forbidden' : missing ? 'not_found' : 'api_error', error: message };
  }
  if (!res || res.error) {
    return { ok: false, code: 'unavailable', error: String((res && res.error) || 'No response.') };
  }
  const grade = (g) => (g === 'confirmed' ? 'confirmed' : 'inferred');
  const shapeMember = (x) => ({
    memberName: trim(x.memberName, 80),
    confidence: grade(x.confidence),
    basis: {
      committedSessions: Number.isFinite(x.basis && x.basis.committedSessions) ? x.basis.committedSessions : 0,
      decisionCitations: Number.isFinite(x.basis && x.basis.decisionCitations) ? x.basis.decisionCitations : 0,
      matchedSessions: Number.isFinite(x.basis && x.basis.matchedSessions) ? x.basis.matchedSessions : 0,
    },
    commits: Number.isFinite(x.commits) ? x.commits : 0,
    files: Array.isArray(x.files) ? x.files.slice(0, 12).map((p) => trim(p, PATH_MAX)) : undefined,
    moreFiles: Number.isFinite(x.moreFiles) ? x.moreFiles : 0,
    lastActiveAt: typeof x.lastActiveAt === 'string' ? x.lastActiveAt : '',
    inProgress:
      x.inProgress && Number.isFinite(x.inProgress.added)
        ? {
            files: Number.isFinite(x.inProgress.files) ? x.inProgress.files : 0,
            added: x.inProgress.added,
            removed: Number.isFinite(x.inProgress.removed) ? x.inProgress.removed : 0,
            at: typeof x.inProgress.at === 'string' ? x.inProgress.at : '',
          }
        : undefined,
    sessions: (Array.isArray(x.sessions) ? x.sessions : []).slice(0, 6).map((sn) => ({
      title: trim(sn.title, 120) || undefined,
      at: typeof sn.at === 'string' ? sn.at : '',
      committed: sn.committed === true,
    })),
  });
  const out = {
    ok: true,
    projectKey: res.projectKey || key,
    projectName: res.projectName || key,
    workDetail: res.workDetail === true,
  };
  if (res.feature) {
    out.feature = {
      matched: res.feature.matched === true,
      members: (Array.isArray(res.feature.members) ? res.feature.members : []).slice(0, 10).map(shapeMember),
      decisions: (Array.isArray(res.feature.decisions) ? res.feature.decisions : [])
        .slice(0, 8)
        .map((d) => ({ title: trim(d.title, 120), date: typeof d.date === 'string' ? d.date : '' })),
      sessionsMatched: Number.isFinite(res.feature.sessionsMatched) ? res.feature.sessionsMatched : 0,
    };
  }
  if (res.member) {
    const RESOLUTIONS = ['ok', 'not-found', 'ambiguous'];
    out.member = {
      resolution: RESOLUTIONS.includes(res.member.resolution) ? res.member.resolution : 'not-found',
      candidates: Array.isArray(res.member.candidates)
        ? res.member.candidates.slice(0, 8).map((n) => trim(n, 80))
        : undefined,
      memberName: trim(res.member.memberName, 80) || undefined,
      work: res.member.work
        ? {
            totals: {
              sessions: Number.isFinite(res.member.work.totals && res.member.work.totals.sessions)
                ? res.member.work.totals.sessions
                : 0,
              commits: Number.isFinite(res.member.work.totals && res.member.work.totals.commits)
                ? res.member.work.totals.commits
                : 0,
            },
            firstActiveAt: typeof res.member.work.firstActiveAt === 'string' ? res.member.work.firstActiveAt : '',
            lastActiveAt: typeof res.member.work.lastActiveAt === 'string' ? res.member.work.lastActiveAt : '',
            sessions: (Array.isArray(res.member.work.sessions) ? res.member.work.sessions : [])
              .slice(0, 15)
              .map((sn) => ({
                title: trim(sn.title, 120) || undefined,
                at: typeof sn.at === 'string' ? sn.at : '',
                committed: sn.committed === true,
                commits: Number.isFinite(sn.commits) ? sn.commits : 0,
                filesEdited: Number.isFinite(sn.filesEdited) ? sn.filesEdited : undefined,
              })),
            inProgress: res.member.work.inProgress
              ? {
                  files: Number.isFinite(res.member.work.inProgress.files) ? res.member.work.inProgress.files : 0,
                  added: Number.isFinite(res.member.work.inProgress.added) ? res.member.work.inProgress.added : 0,
                  removed: Number.isFinite(res.member.work.inProgress.removed) ? res.member.work.inProgress.removed : 0,
                  at: typeof res.member.work.inProgress.at === 'string' ? res.member.work.inProgress.at : '',
                  sessionTitle: trim(res.member.work.inProgress.sessionTitle, 120) || undefined,
                }
              : undefined,
          }
        : null,
    };
  }
  return out;
}

/**
 * Who else is editing the files I am editing on this project, right now.
 *
 * Self-only and intersection-only on the server: what comes back is a subset of
 * the caller's OWN edited files, annotated with who else is in them. A peer's
 * unrelated work is unreachable through this path.
 */
async function getMyOverlaps({ projectKey, windowHours, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };

  const cfg = settings || store.getSettings();
  let res;
  try {
    res = await sync.myOverlaps({ settings: cfg, projectKey: key, windowHours });
  } catch (e) {
    const message = String((e && e.message) || e);
    const denied = /not visible to you|forbidden|403/i.test(message);
    const missing = /unknown project|not found|404/i.test(message);
    return {
      ok: false,
      code: denied ? 'forbidden' : missing ? 'not_found' : 'api_error',
      error: message,
    };
  }
  if (!res || res.error) {
    return { ok: false, code: 'unavailable', error: String((res && res.error) || 'No response.') };
  }

  const rows = (Array.isArray(res.overlaps) ? res.overlaps : []).slice(0, MAX_OVERLAP_PAIRS);
  return {
    ok: true,
    projectKey: res.projectKey || key,
    projectName: res.projectName || key,
    // False when the org never turned on work detail — no file data exists.
    available: res.available !== false,
    windowHours: typeof res.windowHours === 'number' ? res.windowHours : undefined,
    overlaps: rows.map((o) => ({
      peerId: typeof o.peerId === 'string' ? o.peerId : '',
      peerName: trim(o.peerName, 80),
      // Whitelisted, never passed through: an unrecognised value must degrade
      // to 'unknown' rather than reaching the renderer as free text.
      relation:
        o.relation === 'other-member' || o.relation === 'self-other-device'
          ? o.relation
          : 'unknown',
      sharedFiles: Array.isArray(o.sharedFiles)
        ? o.sharedFiles.slice(0, MAX_OVERLAP_FILES).map((f) => trim(f, PATH_MAX))
        : [],
      moreSharedFiles: typeof o.moreSharedFiles === 'number' ? o.moreSharedFiles : 0,
      peerLastActiveAt: typeof o.peerLastActiveAt === 'string' ? o.peerLastActiveAt : '',
      // Counts only, per shared file. Anything that is not a finite number is
      // dropped rather than coerced — a NaN rendered as 0 would assert the peer
      // changed nothing, which is not what an unknown means.
      sharedFileShapes: Array.isArray(o.sharedFileShapes)
        ? o.sharedFileShapes
            .slice(0, MAX_OVERLAP_FILES)
            .filter(
              (x) =>
                x && typeof x.path === 'string' &&
                Number.isFinite(x.added) && Number.isFinite(x.removed),
            )
            .map((x) => ({ path: trim(x.path, PATH_MAX), added: x.added, removed: x.removed }))
        : [],
    })),
  };
}

/**
 * Recent commits landed on a project — metadata only.
 *
 * There is no diff in this response and there cannot be: Ropeteam stores a sha,
 * not the change. The caller inspects a commit through their OWN clone (see
 * main.cjs `workbench:showCommit`), which is what keeps source code off the wire
 * for this feature entirely.
 */
async function getProjectCommits({ projectKey, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };

  const cfg = settings || store.getSettings();
  let res;
  try {
    res = await sync.projectCommits({ settings: cfg, projectKey: key });
  } catch (e) {
    const message = String((e && e.message) || e);
    const denied = /not visible to you|forbidden|403/i.test(message);
    const missing = /unknown project|not found|404/i.test(message);
    return {
      ok: false,
      code: denied ? 'forbidden' : missing ? 'not_found' : 'api_error',
      error: message,
    };
  }
  if (!res || res.error) {
    return { ok: false, code: 'unavailable', error: String((res && res.error) || 'No response.') };
  }

  const rows = (Array.isArray(res.commits) ? res.commits : []).slice(0, MAX_COMMITS);
  return {
    ok: true,
    projectKey: res.projectKey || key,
    projectName: res.projectName || key,
    commits: rows
      // A sha that is not a sha is not renderable and never clickable.
      .filter((c) => typeof c.sha === 'string' && /^[0-9a-f]{40}$/.test(c.sha))
      .map((c) => ({
        sha: c.sha,
        at: typeof c.at === 'string' ? c.at : '',
        branch: trim(c.branch, 120) || undefined,
        remote: trim(c.remote, 200) || undefined,
        memberName: trim(c.memberName, 80),
        sessionTitle: trim(c.sessionTitle, 120) || undefined,
      })),
  };
}

/**
 * Collaborators on a project — status only, from the existing grant data.
 *
 * The read door is the project's own: someone who cannot see the project cannot
 * see who else can. No new scope, no new storage.
 */
async function getCollaborators({ projectKey, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };

  const cfg = settings || store.getSettings();
  let res;
  try {
    res = await sync.projectAccessList({ settings: cfg, projectKey: key });
  } catch (e) {
    const message = String((e && e.message) || e);
    const denied = /not visible to you|forbidden|403/i.test(message);
    return { ok: false, code: denied ? 'forbidden' : 'api_error', error: message };
  }
  if (!res || res.error) {
    return { ok: false, code: 'unavailable', error: String((res && res.error) || 'No response.') };
  }
  const rows = Array.isArray(res.collaborators) ? res.collaborators.slice(0, 50) : [];
  return {
    ok: true,
    projectKey: res.projectKey || key,
    collaborators: rows.map((c) => ({
      memberId: typeof c.memberId === 'string' ? c.memberId : '',
      name: trim(c.name, 80),
      status: c.status === 'active' || c.status === 'pending' ? c.status : 'revoked',
    })),
  };
}

/**
 * The PRD and the decision log from ONE signed request.
 *
 * `/doc-cached` already returns `{prd, decisions}` together — getProjectContext
 * discards the entries and getProjectDecisions discards the prd, so the context
 * rail was paying two round trips for one response. Measured at 80ms RTT that
 * was ~90ms of pure waste on every cold open, because signed requests serialize
 * through the Step 1 FIFO and each one costs a full turn.
 *
 * Deliberately NOT an aggregation layer: this combines two readers of the SAME
 * route, nothing more. Reads that live behind different routes and different
 * services stay separate — fanning those out server-side would be the generic
 * Context Hub the plan says not to build yet.
 */
async function getProjectOverview({ projectKey, settings } = {}) {
  const key = typeof projectKey === 'string' ? projectKey.trim() : '';
  if (!key) return { ok: false, error: 'A projectKey is required.', code: 'bad_request' };

  const fetched = await fetchDocs(key, settings);
  if (!fetched.ok) return fetched;
  return {
    ok: true,
    context: shapeContext(fetched.res, key),
    decisions: shapeDecisions(fetched.res, key, { limit: DEFAULT_LIMIT }),
  };
}

module.exports = {
  getProjectDecisions,
  getProjectContext,
  getPathKnowledge,
  getProjectList,
  requestProjectAccess,
  getRecentChanges,
  getWorkAttribution,
  getMyOverlaps,
  getProjectCommits,
  getCollaborators,
  getProjectOverview,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  DETAIL_MAX,
  TITLE_MAX,
  SECTION_MAX,
  MAX_OVERLAP_PAIRS,
  MAX_OVERLAP_FILES,
  MAX_COMMITS,
};
