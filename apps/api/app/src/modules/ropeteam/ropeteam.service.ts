import { createHash } from 'node:crypto';
import {
  Optional,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { currentOrgId, runInOrg } from '../../common/context/org-context.js';
import { aboveFloor, clipSnapshotToFloor } from './history-floor.js';
import { displayNameFrom } from './display-name.js';
import { ProjectRegistry, normalizeProjectKey } from './project-registry.js';
import {
  ROPETEAM_EVENTS,
  type BlockerRaisedEvent,
  type CollisionDetectedEvent,
  type SessionsDroppedEvent,
  type WorkArrivedEvent,
} from './ropeteam.events.js';
import { areaFingerprints, collisionPairs, overlapOf } from './work-overlap.js';
import { digestWindowFrom } from './digest-window.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  decryptJson,
  encryptJson,
  searchTokens,
  secondPassRedact,
  transcriptCryptoConfigured,
} from './transcript-crypto.js';
import { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import { TeamsService } from '../teams/teams.service.js';
import type { DigestCadence, OrgRole } from '../orgs/orgs.types.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { UsersService } from '../users/users.service.js';
import { buildRosterTemplateCsv, parseRosterCsv } from '../users/roster-import.js';
import { InvitesService } from '../invites/invites.service.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { OrgsService } from '../orgs/orgs.service.js';
import { OnEvent } from '@nestjs/event-emitter';
import { AVATAR_DATA_URL, AVATAR_MAX_LENGTH, NAME_MAX_LENGTH } from '../users/dto/update-me.dto.js';
import { USER_EVENTS, type UserRenamedEvent } from '../users/users.events.js';
import type { RopeSyncContext } from './device-signature.guard.js';
import { nextTimezone } from './member-timezone.js';
import { NapsterClient } from './napster-client.js';
import { ShotStorageService } from './shot-storage.service.js';
import { NapsterKbSyncService } from './napster-kb-sync.service.js';
import {
  formatEnrollToken,
  importEd25519PublicKey,
  parseEnrollToken,
  randomEnrollToken,
} from './ropeteam-crypto.util.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { ToolSessionStore, type ToolSession } from './tool-session.store.js';
import {
  ACTIVE_WINDOW_MS,
  IDLE_WINDOW_MS,
  MAX_CHECKINS_KEPT,
  MAX_CHECKIN_CALLS_KEPT,
  MAX_CHECKIN_CALL_TURNS,
  MAX_CHECKIN_SUMMARY_CHARS,
  MAX_CHECKIN_TURN_CHARS,
  LEGACY_DIGEST_PAGE,
  MAX_DAILY_TRAIL_POINTS,
  MAX_FORGET_SESSION_IDS,
  MAX_MEMBER_EXCLUDED_PROJECTS,
  MAX_LEGACY_DIGEST_REWRITES,
  MAX_SESSIONS_KEPT,
  MAX_TRAIL_POINTS,
  digestEnvelopeBody,
  emptyWindows,
  emptyUsageWindow,
  type Checkin,
  type CheckinCall,
  type CheckinTurn,
  type DevSnapshot,
  type DevStatus,
  type JudgmentSignals,
  type LiveSitting,
  type ModelUsage,
  type ProgressStory,
  type ProjectUsage,
  type RopeDevice,
  type RopeEnrollToken,
  type RopeEvent,
  type RopePayloadType,
  type Rollup,
  type SessionFiles,
  type SessionShot,
  type TranscriptTurn,
  type SessionSummary,
  type CommitRef,
  type UncommittedShape,
  type TeamSnapshot,
  type TrailPoint,
  type UsageWindow,
  type Windows,
} from './ropeteam.types.js';

const ENROLL_TOKEN_TTL_MS = 24 * 60 * 60_000;

/**
 * Coerce an incoming trail array into TrailPoints, KEEPING the per-bucket
 * cost/words (and label) the desktop app sends. The old mapping kept only
 * `{ t, tok }`, so the manager UI's "Cost over time" / "Your input over time"
 * charts never had per-bucket data and always fell to their empty state even
 * though the window totals were populated.
 */
function toTrailPoints(raw: unknown[]): TrailPoint[] {
  return (raw as Record<string, unknown>[])
    .filter((p) => typeof p.t === 'string' && typeof p.tok === 'number')
    .map((p) => {
      const point: TrailPoint = { t: p.t as string, tok: p.tok as number };
      if (typeof p.cost === 'number') point.cost = p.cost;
      if (typeof p.words === 'number') point.words = p.words;
      if (typeof p.label === 'string') point.label = p.label;
      return point;
    });
}

/** "Ana R." → "AR"; falls back to the first two letters of a single word. */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * A live sitting is only "live" while it is recent.
 *
 * The desktop clears its own `live` on any heartbeat where nothing has run for
 * ACTIVE_WINDOW_MS — but a laptop that closes mid-sitting stops heartbeating
 * altogether, and the last block it sent then sticks forever. Every read goes
 * through here so a stale sitting cannot be presented as current work hours
 * after it ended.
 */
function freshLive(live: LiveSitting | null | undefined): LiveSitting | null {
  if (!live) return null;
  const end = live.endTs ?? live.startTs;
  if (!end) return live;
  const age = Date.now() - new Date(end).getTime();
  return Number.isNaN(age) || age <= ACTIVE_WINDOW_MS ? live : null;
}

/**
 * Presence, from two facts that must agree.
 *
 * `lastActivity` alone means "this app synced recently", not "this person is
 * working" — the desktop heartbeats every 45s and batches session summaries
 * every 3 minutes whether or not anything happened, so an app left open all
 * weekend read as 'active' forever. A green dot that only proves an app is
 * running is worse than no dot: it tells a manager someone is at work.
 *
 * So 'active' now needs a live sitting too. `idle` and `away` still decay on
 * sync age alone, which is what those two states have always meant.
 *
 * Consequence worth knowing: a member working entirely inside a private or
 * excluded project has no live block and reads 'idle'. That is consistent —
 * work nobody can see should not generate presence either.
 */
/**
 * Does this project name fall under an exclusion?
 *
 * Exact match is not enough, because the name itself changed shape. Desktop
 * builds before the `cwd` fix reported only the last hyphen-delimited token of
 * Claude Code's encoded transcript directory — `ropeteam-api` arrived as `api`.
 * A member who excluded `api` and then upgraded would have had that exclusion
 * silently stop matching, and work they had deliberately purged would reappear
 * on their manager's screen.
 *
 * So a stored exclusion also matches the fuller name it was a suffix of, and
 * vice versa for a member still on an old build. This deliberately over-matches
 * rather than under-matches: hiding one project too many is a nuisance, showing
 * one that was purged is a broken promise.
 */
function isExcludedProject(project: string | undefined, excluded: Set<string>): boolean {
  if (!project) return false;
  const p = project.toLowerCase();
  if (excluded.has(p)) return true;
  for (const e of excluded) {
    if (p.endsWith(`-${e}`) || e.endsWith(`-${p}`)) return true;
  }
  return false;
}

function statusFromLastActivity(
  lastActivity: string | null,
  live: LiveSitting | null | undefined,
): DevStatus {
  if (!lastActivity) return 'away';
  const age = Date.now() - new Date(lastActivity).getTime();
  if (age <= ACTIVE_WINDOW_MS) return freshLive(live) ? 'active' : 'idle';
  if (age <= IDLE_WINDOW_MS) return 'idle';
  return 'away';
}

/**
 * Leverage ratio = AI tokens produced per word the developer actually typed.
 * Derived here at read time from the windows the desktop app already syncs
 * (`tokens`/`words`) — the device never emits this signal, so nothing in the
 * distributed app has to change. We read the widest window available (`all`
 * for a stable lifetime figure, falling back for older clients that only send
 * `month`/`week`) and return undefined when there are no typed words to divide
 * by, so the UI renders "—" instead of a misleading 0.
 */
function deriveLeverageRatio(windows: DevSnapshot['windows']): number | undefined {
  const w: UsageWindow | undefined = windows.all ?? windows.month ?? windows.week;
  if (!w || !w.words) return undefined;
  return Math.round((w.tokens / w.words) * 100) / 100;
}

/** Return a snapshot with `signals.leverageRatio` filled in (see deriveLeverageRatio).
 *  Copies `signals` rather than mutating it so the stored repo object is left intact. */
function withLeverageRatio(snap: DevSnapshot): DevSnapshot {
  const leverageRatio = deriveLeverageRatio(snap.windows);
  if (leverageRatio === undefined) return snap;
  return { ...snap, signals: { ...snap.signals, leverageRatio } };
}

const isToday = (iso: string, now: Date) => new Date(iso).toDateString() === now.toDateString();
const isYesterday = (iso: string, now: Date) => {
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  return new Date(iso).toDateString() === y.toDateString();
};
const isWithinDays = (iso: string, now: Date, days: number) =>
  now.getTime() - new Date(iso).getTime() <= days * 24 * 60 * 60_000;

/**
 * The windows the desktop app computes for its own usage card: bucketed by the
 * timestamp of each usage *record*, over its full local history, with `prompts`
 * and `words` counted from the input log. Tier-1 safe — five numbers per window,
 * no text. Authoritative whenever it's present.
 */
function normalizeWindows(raw: unknown): DevSnapshot['windows'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  // Distinct from `num()` above: the token-type breakdown is genuinely
  // optional (older clients never send it), so a missing field must stay
  // `undefined`, not silently become 0 — otherwise "Output 0" reads as "this
  // member produced zero output tokens" instead of "not synced yet".
  const optNum = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
  const win = (v: unknown): UsageWindow => {
    const w = (v ?? {}) as Record<string, unknown>;
    return {
      cost: num(w.cost),
      tokens: num(w.tokens),
      requests: num(w.requests),
      words: num(w.words),
      prompts: num(w.prompts),
      inputTokens: optNum(w.inputTokens),
      outputTokens: optNum(w.outputTokens),
      cacheWriteTokens: optNum(w.cacheWriteTokens),
      cacheReadTokens: optNum(w.cacheReadTokens),
      models: Array.isArray(w.models)
        ? (w.models as Record<string, unknown>[])
            .map(normalizeModelUsage)
            .filter((m): m is ModelUsage => m !== null)
        : undefined,
      projects: Array.isArray(w.projects)
        ? (w.projects as Record<string, unknown>[])
            .map(normalizeProjectUsage)
            .filter((p): p is ProjectUsage => p !== null)
        : undefined,
      // Must survive ingest: the read path serves a window only when this marker
      // proves the device clamped to the history floor, so dropping it here would
      // blank every window for every client instead of just the stale ones.
      fromMs: optNum(w.fromMs),
    };
  };
  const keys = ['today', 'yesterday', 'week', 'month'] as const;
  if (!keys.some((k) => src[k] && typeof src[k] === 'object')) return null;
  return {
    today: win(src.today),
    yesterday: win(src.yesterday),
    week: win(src.week),
    month: win(src.month),
    // Present once the desktop app syncs them — omitted (not zeroed) for
    // older clients so the UI can tell "no quarter data yet" apart from "$0
    // spent this quarter".
    quarter: src.quarter && typeof src.quarter === 'object' ? win(src.quarter) : undefined,
    year: src.year && typeof src.year === 'object' ? win(src.year) : undefined,
    all: src.all && typeof src.all === 'object' ? win(src.all) : undefined,
    // Same optional-not-zeroed treatment: the Analytics view distinguishes
    // "this client is too old to send a calendar week" (fall back to rolling)
    // from "the calendar week really is empty".
    weekCalendar:
      src.weekCalendar && typeof src.weekCalendar === 'object' ? win(src.weekCalendar) : undefined,
    monthCalendar:
      src.monthCalendar && typeof src.monthCalendar === 'object'
        ? win(src.monthCalendar)
        : undefined,
  };
}

/**
 * Fallback for app versions that don't send `windows` yet. Approximate on three
 * counts, all of which the synced windows fix: it buckets a session by `startedAt`,
 * so a long-running session's work never lands in "today"; it only sees the sessions
 * still on the snapshot (capped at MAX_SESSIONS_KEPT); and `prompts` is a stand-in
 * (sub-task count) while `requests`/`words` stay 0 — none of it is on the wire here.
 */
function recomputeWindows(sessions: SessionSummary[]): DevSnapshot['windows'] {
  const now = new Date();
  const windows = emptyWindows();
  for (const s of sessions) {
    if (!s.startedAt) continue;
    // Narrowed to the four non-optional keys `emptyWindows()` always
    // populates — quarter/year/all only arrive from the synced windows path.
    const bucket: ('today' | 'yesterday' | 'week' | 'month')[] = [];
    if (isToday(s.startedAt, now)) bucket.push('today');
    if (isYesterday(s.startedAt, now)) bucket.push('yesterday');
    if (isWithinDays(s.startedAt, now, 7)) bucket.push('week');
    if (isWithinDays(s.startedAt, now, 30)) bucket.push('month');
    for (const key of bucket) {
      windows[key].cost += s.costUsd;
      windows[key].tokens += s.tokens?.total ?? 0;
      windows[key].prompts += s.subTasks?.length ?? 0;
    }
  }
  return windows;
}

/** Accepts either `{total}` or `{input, output}` — normalizes to `{total}`. */
function normalizeTokens(raw: unknown): { total: number } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.total === 'number') return { total: r.total };
  if (typeof r.input === 'number' || typeof r.output === 'number') {
    return { total: ((r.input as number) ?? 0) + ((r.output as number) ?? 0) };
  }
  return undefined;
}

/** Per-model usage from the payload — names + numbers only, nothing else accepted. */
function normalizeModelUsage(raw: Record<string, unknown>): ModelUsage | null {
  if (typeof raw.name !== 'string') return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    name: raw.name.slice(0, 80),
    cost: num(raw.cost),
    tokens: num(raw.tokens),
    requests: num(raw.requests),
  };
}

/** Per-project rollup within a window — names + numbers only, same Tier-1
 *  bar as `normalizeModelUsage`. */
function normalizeProjectUsage(raw: Record<string, unknown>): ProjectUsage | null {
  if (typeof raw.name !== 'string') return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    name: raw.name.slice(0, 80),
    cost: num(raw.cost),
    tokens: num(raw.tokens),
    requests: num(raw.requests),
    inputTokens: num(raw.inputTokens),
    outputTokens: num(raw.outputTokens),
    cacheWriteTokens: num(raw.cacheWriteTokens),
    cacheReadTokens: num(raw.cacheReadTokens),
  };
}

/**
 * A shot is only as trustworthy as the rest of the payload — the data URL is
 * checked for shape (a real base64 image, not arbitrary text riding an <img>)
 * and size, the caption clipped like every other string. Anything off drops
 * the shot, never the session.
 */
const MAX_SHOT_DATAURL_CHARS = 220_000;
// The upload route caps the file at 2 MB, but this one rides inside a signed
// JSON envelope against a 2 MB body limit, so it has to leave room for both.
const MAX_IMPORT_CHARS = 1024 * 1024;
const SHOT_DATAURL_RE = /^data:image\/(?:png|jpe?g);base64,[A-Za-z0-9+/]+=*$/;

// Mirrors the desktop's shot-caption.cjs (duplicated until a shared package
// carries it): a caption keeps only the whitelisted build phrase. Old desktop
// builds still upload captions holding raw prompt and command text, so the
// server holds the line at ingest too, and the self-heal at merge time cleans
// what earlier builds already stored.
const BUILD_PHRASE_RE =
  /\b(vite build|npm run build|npm run dev|yarn (?:build|dev)|pnpm (?:build|dev)|electron-builder|next (?:build|dev)|webpack|tsc -b|cargo build|xcodebuild)\b/i;

export function safeShotCaption(caption: unknown): string | undefined {
  const m = BUILD_PHRASE_RE.exec(typeof caption === 'string' ? caption : '');
  return m ? `Built via \`${m[1]}\`` : undefined;
}

function normalizeShot(raw: unknown): SessionShot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const shot = raw as Record<string, unknown>;
  if (typeof shot.ts !== 'string' || Number.isNaN(Date.parse(shot.ts))) return undefined;
  if (
    typeof shot.dataUrl !== 'string' ||
    shot.dataUrl.length > MAX_SHOT_DATAURL_CHARS ||
    !SHOT_DATAURL_RE.test(shot.dataUrl)
  )
    return undefined;
  return {
    ts: shot.ts,
    caption: safeShotCaption(shot.caption),
    dataUrl: shot.dataUrl,
  };
}

const TURNS_PER_CHUNK = 40;
const MAX_STORED_TURNS = 2000;
/** A blocker older than this stops being offered to the room relay. */
const BLOCKER_RELAY_WINDOW_MS = 48 * 3600e3;
const MAX_TURNS_PER_POST = 600;
const MAX_TURN_TEXT = 16000;

/**
 * Tier-2 turns, untrusted like everything a device sends. The second-pass
 * redaction runs here because an old or hostile client may not have run the
 * desktop's — more, never less.
 */
function normalizeTurns(raw: unknown): TranscriptTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: TranscriptTurn[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (out.length >= MAX_TURNS_PER_POST) break;
    if (!v || typeof v !== 'object') continue;
    const t = v as Record<string, unknown>;
    if (typeof t.uuid !== 'string' || !t.uuid || t.uuid.length > 80) continue;
    if (t.role !== 'user' && t.role !== 'assistant') continue;
    if (typeof t.text !== 'string' || !t.text) continue;
    if (seen.has(t.uuid)) continue;
    seen.add(t.uuid);
    out.push({
      uuid: t.uuid,
      ts: typeof t.ts === 'string' ? t.ts.slice(0, 40) : '',
      role: t.role,
      text: secondPassRedact(t.text.slice(0, MAX_TURN_TEXT)),
    });
  }
  return out;
}

/** One stored turn as a single compact line — speaker, whitespace collapsed, re-redacted, capped. */
function condenseTurn(t: TranscriptTurn, max: number): string {
  const who = t.role === 'assistant' ? 'assistant' : 'member';
  const text = secondPassRedact((t.text || '').replace(/\s+/g, ' ').trim()).slice(0, max);
  return text ? `${who}: ${text}` : '';
}

/**
 * A short excerpt of one conversation — the opening exchange and the latest
 * turns, never the raw middle, so a report can say how the work started and
 * where it stands without the whole thread riding into a prompt. Budget is a
 * character ceiling shared across the picked turns.
 */
function excerptFromTurns(turns: TranscriptTurn[], budget: number): string {
  if (!turns.length || budget <= 0) return '';
  const idx = new Set<number>();
  for (const i of [0, 1, 2, turns.length - 2, turns.length - 1]) {
    if (i >= 0 && i < turns.length) idx.add(i);
  }
  const picks = [...idx].sort((a, b) => a - b);
  const perTurn = Math.max(80, Math.floor(budget / picks.length));
  const lines: string[] = [];
  let used = 0;
  for (const i of picks) {
    if (used >= budget) break;
    const line = condenseTurn(turns[i], Math.min(perTurn, budget - used));
    if (line) {
      lines.push(line);
      used += line.length;
    }
  }
  return lines.join('\n');
}

const FILES_EDITED_MAX = 200;
const FILES_READ_MAX = 100;

/**
 * Tier 1½ file sets, treated as untrusted like the rest of the payload. The
 * client already reduced to repo-relative — anything that still looks like an
 * absolute path or walks upward is cut to its basename here, so a hostile or
 * buggy client cannot ship directory layout the promise says stays home.
 */
function normalizeFileSet(raw: unknown): SessionFiles | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const f = raw as Record<string, unknown>;
  const clean = (list: unknown, cap: number): string[] => {
    if (!Array.isArray(list)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const v of list) {
      if (out.length >= cap) break;
      if (typeof v !== 'string') continue;
      let p = v.trim().slice(0, 240);
      if (!p) continue;
      // Repo-relative paths contain forward slashes and nothing else — a
      // leading slash, a drive letter, any backslash, or an upward walk is
      // layout the promise says stays home, so it reduces to the basename.
      if (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.includes('\\') || p.includes('..')) {
        p = p.split(/[\\/]/).pop() ?? '';
      }
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push(p);
    }
    return out;
  };
  const edited = clean(f.edited, FILES_EDITED_MAX);
  const read = clean(f.read, FILES_READ_MAX);
  return edited.length || read.length ? { edited, read } : undefined;
}

/** Commits a session landed — the SERVER's shape, not the payload's.
 *
 *  Metadata only, and enforced here rather than trusted: a sha must be a real
 *  40-hex object name, a remote is length-capped, and any extra field a client
 *  invents (a message, a diff, a file list) is dropped on the floor. This is the
 *  same discipline every other untrusted sub-object gets at ingest. */
const SHA_RE = /^[0-9a-f]{40}$/;
const MAX_COMMITS_PER_SESSION = 10;

function normalizeCommits(raw: unknown): CommitRef[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CommitRef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_COMMITS_PER_SESSION) break;
    const c = (item ?? {}) as Record<string, unknown>;
    const sha = typeof c.sha === 'string' ? c.sha.toLowerCase() : '';
    const at = typeof c.at === 'string' ? c.at : '';
    if (!SHA_RE.test(sha) || !at || seen.has(sha)) continue;
    seen.add(sha);
    out.push({
      sha,
      at,
      branch: typeof c.branch === 'string' ? c.branch.slice(0, 200) : undefined,
      remote: typeof c.remote === 'string' ? c.remote.slice(0, 300) : undefined,
    });
  }
  return out.length ? out : undefined;
}

/** Shape only: every field is a number or a path, and none of it is content. */
const MAX_SHAPE_FILES_PER_SESSION = 25;

function normalizeUncommitted(raw: unknown): UncommittedShape | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  const rows = Array.isArray(u.files) ? u.files : [];
  const files: UncommittedShape['files'] = [];
  const seen = new Set<string>();
  for (const item of rows) {
    if (files.length >= MAX_SHAPE_FILES_PER_SESSION) break;
    const f = (item ?? {}) as Record<string, unknown>;
    const path = typeof f.path === 'string' ? f.path.slice(0, 200) : '';
    // Absolute paths would disclose the layout of someone's machine; the client
    // sends repo-relative, and anything else is dropped rather than trimmed.
    if (!path || path.startsWith('/') || path.includes('..') || seen.has(path)) continue;
    seen.add(path);
    const num = (v: unknown): number =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 1_000_000) : 0;
    files.push({
      path,
      added: num(f.added),
      removed: num(f.removed),
      ...(f.binary === true ? { binary: true } : {}),
    });
  }
  const count = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 100_000) : 0;
  const untracked = count(u.untracked);
  if (!files.length && !untracked) return undefined;
  return {
    files,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
    untracked,
    at: typeof u.at === 'string' ? u.at : new Date().toISOString(),
  };
}

function normalizeSession(raw: Record<string, unknown>): SessionSummary | null {
  if (typeof raw.sessionId !== 'string' || typeof raw.costUsd !== 'number') return null;
  return {
    sessionId: raw.sessionId,
    title: typeof raw.title === 'string' ? raw.title : undefined,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    project: typeof raw.project === 'string' ? raw.project : undefined,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : undefined,
    endedAt: typeof raw.endedAt === 'string' ? raw.endedAt : undefined,
    tokens: normalizeTokens(raw.tokens),
    costUsd: raw.costUsd,
    private: raw.private === true,
    subTasks: Array.isArray(raw.subTasks)
      ? (raw.subTasks as Record<string, unknown>[])
          .filter((t) => typeof t.summary === 'string' && typeof t.costUsd === 'number')
          .map((t) => ({
            summary: t.summary as string,
            costUsd: t.costUsd as number,
            resolved: typeof t.resolved === 'boolean' ? t.resolved : undefined,
          }))
      : undefined,
    shot: normalizeShot(raw.shot),
    files: normalizeFileSet(raw.files),
    committed: raw.committed === true ? true : undefined,
    commits: normalizeCommits(raw.commits),
    uncommitted: normalizeUncommitted(raw.uncommitted),
  };
}

/**
 * Session ids the member has marked private, carried on every
 * `session_summaries` body (SYNC-PROTOCOL.md §5). Ids only — no title, no
 * description, nothing else ever rides along, so this can name a session
 * without describing it.
 *
 * Absent (any client predating the field) normalizes to nothing to forget,
 * which is the required no-op. Untrusted like the rest of the payload: strings
 * only, deduped, each clipped, and the list itself capped.
 */
function normalizeForgetIds(raw: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(raw)) return ids;
  for (const v of raw) {
    if (ids.size >= MAX_FORGET_SESSION_IDS) break;
    if (typeof v !== 'string') continue;
    const id = v.trim().slice(0, 200);
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Fingerprint of what a batch asked us to forget, stored on the snapshot as
 * `forgetHash`. Answers the one question the list itself cannot: has the
 * member's private set CHANGED, or is this the same list arriving on the same
 * three-minute cadence for the twentieth time today? Sorted first, so the
 * client's ordering can't change the answer.
 */
function forgetHashOf(forget: Set<string>): string {
  return createHash('sha256')
    .update([...forget].sort().join('\n'))
    .digest('hex')
    .slice(0, 32);
}

function normalizeCheckin(raw: Record<string, unknown>): Checkin | null {
  const validTypes = ['doing', 'blocker', 'win', 'note'];
  if (
    typeof raw.ts !== 'string' ||
    typeof raw.text !== 'string' ||
    !validTypes.includes(raw.type as string)
  ) {
    return null;
  }
  return { ts: raw.ts, type: raw.type as Checkin['type'], text: raw.text };
}

/**
 * Merge `incoming` into `existing`, collapsing duplicates by CONTENT WITHIN A
 * CALENDAR DAY — one row per distinct (day, type, text), keeping the most
 * recent occurrence — newest first, capped at MAX_CHECKINS_KEPT. Shared by
 * the `checkins` sync payload and the save_checkin tool.
 *
 * Day-scoped, not unbounded: the duplicates worth collapsing all land on the
 * same day (the save_checkin tool vs the desktop's post-call recap fallback
 * fire minutes apart for one call, and the desktop resends its whole local
 * history every sync tick). But the same words on a LATER day are a real new
 * check-in — "still blocked on X" re-reported tomorrow is information a
 * manager should see as today's status, not have silently swallowed.
 */
function mergeCheckins(existing: Checkin[], incoming: Checkin[]): Checkin[] {
  const byContent = new Map<string, Checkin>();
  for (const c of [...existing, ...incoming]) {
    // Scoped to the calendar day: the tool-write vs recap-fallback race (and
    // whole-history resends) collapse — they land minutes apart — while the
    // same words re-reported on a LATER day stay a separate check-in, since
    // "still blocked on X" today is new information, not a duplicate.
    const key = `${c.ts.slice(0, 10)}|${c.type}|${c.text}`;
    const prev = byContent.get(key);
    if (!prev || c.ts.localeCompare(prev.ts) > 0) byContent.set(key, c);
  }
  return [...byContent.values()]
    .sort((a, b) => b.ts.localeCompare(a.ts))
    .slice(0, MAX_CHECKINS_KEPT);
}

/**
 * A recorded check-in call — verbatim transcript + Edo's spoken recap. Bounded
 * on every axis (turn count, per-turn length, summary length) so a single
 * payload can't bloat a snapshot document.
 */
function normalizeCheckinCall(raw: Record<string, unknown>): CheckinCall | null {
  if (typeof raw.id !== 'string' || typeof raw.ts !== 'string') return null;
  const rawTurns = Array.isArray(raw.transcript)
    ? (raw.transcript as Record<string, unknown>[])
    : [];
  const transcript: CheckinTurn[] = rawTurns
    .filter((t) => typeof t.text === 'string' && (t.role === 'user' || t.role === 'assistant'))
    .slice(0, MAX_CHECKIN_CALL_TURNS)
    .map((t) => ({
      role: t.role as CheckinTurn['role'],
      text: (t.text as string).slice(0, MAX_CHECKIN_TURN_CHARS),
    }));
  const summary =
    typeof raw.summary === 'string' ? raw.summary.slice(0, MAX_CHECKIN_SUMMARY_CHARS) : '';
  // Nothing worth keeping if there's neither a summary nor any turns.
  if (!summary && transcript.length === 0) return null;
  return { id: raw.id, ts: raw.ts, summary, transcript };
}

/**
 * The ONE thing a tool may say back to the voice agent when it cannot identify
 * the call.
 *
 * This text is read by a model that is mid-conversation with a person, so it is
 * an instruction, not a diagnostic. The old messages named the missing
 * parameter — "memberId is required" — and the agent did the only thing it
 * could with a required argument it did not have: it asked the member for their
 * member id, out loud, while wrapping up the call. Never hand a voice agent a
 * string it can turn into a question. The real reason is logged server-side,
 * where it belongs.
 */
const UNIDENTIFIED_CALL =
  'Do not ask the member for any id or reference — they do not have one. Apologise briefly, ' +
  'tell them their check-in could not be saved this time and that they can add it from the ' +
  'app, then end the call normally.';

/**
 * Rope Team — ingests the Ropeteam desktop app's signed Tier-1 sync payloads
 * and serves the materialized TeamSnapshot the manager Overview page reads.
 * See ropeteam.types.ts for the full contract and rationale.
 */
@Injectable()
export class RopeteamService {
  private readonly logger = new Logger(RopeteamService.name);

  constructor(
    private readonly repo: RopeteamRepository,
    private readonly users: UsersService,
    private readonly teams: TeamsService,
    private readonly mail: MailService,
    private readonly kbSync: NapsterKbSyncService,
    private readonly napster: NapsterClient,
    private readonly cfg: AppConfigService,
    private readonly toolSessions: ToolSessionStore,
    private readonly shots: ShotStorageService,
    private readonly invites: InvitesService,
    private readonly orgs: OrgsRepository,
    private readonly orgsService: OrgsService,
    private readonly memberships: MembershipsRepository,
    // Optional so specs constructed before the event bus keep building; in
    // the app it is always present (EventEmitterModule is global).
    @Optional() private readonly domainEvents?: EventEmitter2,
  ) {}

  /**
   * Swap stored shot keys for short-lived presigned URLs. Called on the READ
   * paths only, after the caller has already passed the visibility check —
   * so a URL only ever reaches someone entitled to the member's data, and
   * expires on its own if it escapes. Inline (dev) shots pass through
   * untouched; the UI reads `url ?? dataUrl` either way.
   */
  private async signShots(sessions: SessionSummary[]): Promise<void> {
    if (!this.shots.configured) return;
    await Promise.all(
      sessions.map(async (s) => {
        if (!s.shot?.key) return;
        const url = await this.shots.presign(s.shot.key);
        if (url) s.shot = { ...s.shot, url };
      }),
    );
  }

  // ── enrollment ──────────────────────────────────────────────────────────

  /**
   * Self-service by default; an admin may mint on behalf of another user —
   * the path for someone who only ever uses the Ropeteam desktop app and
   * never logs into this site. Emails the token to the target automatically
   * (best-effort: a delivery failure doesn't fail the request — the caller
   * still gets the token back to relay manually, e.g. via Slack).
   */
  async issueEnrollToken(
    actorId: string,
    targetUserId?: string,
  ): Promise<{ token: string; expiresAt: string; emailedTo?: string; emailError?: string }> {
    const memberId = targetUserId ?? actorId;
    if (memberId !== actorId && !callerIsOrgStaff()) {
      throw new ForbiddenException('Only an admin can issue an enrollment token for someone else');
    }
    const target = await this.users.findById(memberId); // 404s if the target doesn't exist

    const now = new Date();
    const expiresAt = new Date(now.getTime() + ENROLL_TOKEN_TTL_MS).toISOString();
    // This runs inside an authenticated request, so the tenant is already in
    // scope — the token is minted for the org the issuer is acting in, and
    // carries that org in its own id so `/enroll` (which arrives with no tenant
    // at all) knows which partition to look in. See formatEnrollToken.
    const orgId = currentOrgId();
    const token: RopeEnrollToken = {
      id: formatEnrollToken(orgId),
      orgId,
      memberId,
      issuedBy: actorId,
      issuedAt: now.toISOString(),
      expiresAt,
      ttl: Math.floor(ENROLL_TOKEN_TTL_MS / 1000),
    };
    await this.repo.createEnrollToken(token);
    this.logger.log(`Enrollment token issued for ${memberId} by ${actorId}`);

    let emailedTo: string | undefined;
    let emailError: string | undefined;
    if (target.email) {
      try {
        await this.mail.sendEmail(this.enrollEmail(target.email, target.name, token.id, expiresAt));
        emailedTo = target.email;
      } catch (err) {
        emailError = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Enrollment email to ${target.email} failed: ${emailError}`);
      }
    }

    return { token: token.id, expiresAt, emailedTo, emailError };
  }

  private enrollEmail(to: string, name: string | undefined, token: string, expiresAt: string) {
    const expiresLocal = new Date(expiresAt).toLocaleString();
    const greeting = name ? `Hi ${name.split(' ')[0]},` : 'Hi,';
    const subject = 'Connect Ropeteam to your account';
    const textBody =
      `${greeting}\n\n` +
      `Open the Ropeteam desktop app and paste this one-time enrollment code:\n\n` +
      `${token}\n\n` +
      `It expires ${expiresLocal} and can only be used once. If you weren't expecting this, ` +
      `you can ignore this email.\n`;
    const htmlBody =
      '<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#111">' +
      `<p>${greeting}</p>` +
      '<p>Open the Ropeteam desktop app and paste this one-time enrollment code:</p>' +
      `<p style="font-size:20px;font-weight:600;letter-spacing:1px;margin:16px 0;font-family:monospace">${token}</p>` +
      `<p style="color:#666;font-size:14px">It expires ${expiresLocal} and can only be used once. If you weren't expecting this, you can ignore this email.</p>` +
      '</body></html>';
    return { to, subject, textBody, htmlBody };
  }

  /** POST /enroll — no signature yet; the one-time token is the bootstrap credential. */
  async enroll(input: {
    enrollToken: string;
    publicKey: string;
    displayName?: string;
    deviceInfo?: RopeDevice['deviceInfo'];
  }): Promise<{ memberId: string; orgId: string; deviceId: string; name: string; email: string }> {
    // The only route in the sync protocol that arrives with no tenant: no
    // device (this creates it), no session, no signature. The org travels in
    // the credential itself (`${orgId}.${secret}` — see formatEnrollToken), so
    // we can enter that partition and let the lookup inside it prove the token
    // is real. The prefix grants nothing on its own: a fabricated
    // `${someOrgId}.${guess}` still has to match a stored, unexpired, unused
    // row. Note we scope to the org named by the token and NOT to any org the
    // caller asserts — there is no caller here to assert one.
    const parsed = parseEnrollToken(input.enrollToken);
    if (!parsed) throw new ForbiddenException('Unknown or already-used enrollment token');

    return runInOrg(
      { orgId: parsed.orgId, userId: '', role: 'member' },
      async (): Promise<{
        memberId: string;
        orgId: string;
        deviceId: string;
        name: string;
        email: string;
      }> => {
        const record = await this.repo.findEnrollToken(input.enrollToken);
        if (!record) throw new ForbiddenException('Unknown or already-used enrollment token');
        if (record.usedAt) throw new ForbiddenException('This enrollment token was already used');
        if (new Date(record.expiresAt).getTime() < Date.now()) {
          throw new ForbiddenException('This enrollment token has expired');
        }

        // Validate the key is actually importable before binding it to a device.
        importEd25519PublicKey(input.publicKey);

        const deviceId = randomEnrollToken();
        const device: RopeDevice = {
          id: deviceId,
          // Stamped from the STORED token, never from anything the client sent.
          // This is the field every later request's tenant is derived from, so
          // it must originate server-side.
          orgId: record.orgId,
          memberId: record.memberId,
          deviceId,
          publicKeyBase64: input.publicKey,
          status: 'active',
          enrolledAt: new Date().toISOString(),
          displayName: input.displayName,
          deviceInfo: input.deviceInfo,
        };
        await this.repo.saveDevice(device);
        await this.repo.markEnrollTokenUsed(input.enrollToken, new Date().toISOString());
        // Hand the roster identity back so the desktop can default the member's
        // display name from the server's record instead of asking them to type it.
        // A member invited without a name gets the one they typed at enrollment,
        // so team views show it instead of a prettified email.
        let name = '';
        let email = '';
        try {
          const user = await this.users.findById(record.memberId);
          name = user.name ?? '';
          email = user.email;
          const typed = (input.displayName ?? '').trim().slice(0, NAME_MAX_LENGTH);
          // An address is not a typed name — older desktops sent one here, and
          // seeding it would freeze the email as the roster name everywhere.
          if (!name && typed && !typed.includes('@')) {
            name = typed;
            await this.users.updateProfile(record.memberId, { name });
          }
        } catch {
          /* member deleted between mint and redeem — enrollment still stands */
        }
        await this.ensureSnapshot(record.memberId);
        // A re-enrolling member may carry a snapshot whose name froze before
        // they had one — heal it here rather than waiting for the next batch.
        if (name) await this.refreshSnapshotName(record.memberId, name);
        this.logger.log(
          `Device ${deviceId} enrolled for member ${record.memberId} in org ${record.orgId}`,
        );
        return { memberId: record.memberId, orgId: record.orgId, deviceId, name, email };
      },
    );
  }

  /** POST /keys/rotate — signed by the CURRENT key (verified by DeviceSignatureGuard). */
  async rotateKey(ctx: RopeSyncContext, newPublicKeyBase64: unknown): Promise<{ ok: true }> {
    if (typeof newPublicKeyBase64 !== 'string') {
      throw new ForbiddenException('body.newPublicKey is required');
    }
    importEd25519PublicKey(newPublicKeyBase64); // throws if malformed
    await this.repo.saveDevice({ ...ctx.device, publicKeyBase64: newPublicKeyBase64 });
    this.logger.log(`Device ${ctx.device.deviceId} rotated its key`);
    return { ok: true };
  }

  /** POST /admin/revoke — JWT-authenticated admin action, not device-signed. */
  async revokeDevice(actorId: string, memberId: string, deviceId: string): Promise<{ ok: true }> {
    if (!callerIsOrgStaff()) throw new ForbiddenException('Only an admin can revoke a device');
    const device = await this.repo.findDevice(memberId, deviceId);
    if (!device) throw new NotFoundException('Device not found');
    await this.repo.saveDevice({
      ...device,
      status: 'revoked',
      revokedAt: new Date().toISOString(),
    });
    this.logger.log(`Device ${deviceId} (member ${memberId}) revoked by admin ${actorId}`);
    return { ok: true };
  }

  /**
   * Team-wide history floor as epoch ms, or null when unset.
   *
   * The desktop applies this window to its trails, but session summaries and
   * check-ins are sent from the member's full local history — so the floor has
   * to be enforced here too, or activity from before it lands anyway. Enforcing
   * it server-side also means moving the date takes effect for every already
   * installed build, with no rebuild.
   */
  private historyFloorMs(): number | null {
    const raw = (process.env.ROPETEAM_HISTORY_FROM ?? '').trim() || this.cfg.ropeteam.historyFrom;
    if (!raw) return null;
    const ms = Date.parse(raw);
    return Number.isNaN(ms) ? null : ms;
  }

  /** Drop entries dated before the team-wide floor. Undated entries are kept. */
  private aboveHistoryFloor<T>(items: T[], tsOf: (item: T) => string | undefined): T[] {
    const floor = this.historyFloorMs();
    if (floor === null) return items;
    return items.filter((item) => {
      const t = Date.parse(tsOf(item) ?? '');
      return Number.isNaN(t) || t >= floor;
    });
  }

  /**
   * Same floor, for the hour- and day-bucketed trails. Their keys are the
   * member's LOCAL bucket start, so a bucket holding only post-floor work can
   * still be stamped before it — an IST day starts 05:30 ahead of UTC, which put
   * every member's first legitimate day one point below a naive comparison. Keep
   * a bucket when any part of the day it covers is on or after the floor.
   */
  private bucketsAboveHistoryFloor<T extends { t: string }>(items: T[]): T[] {
    const floor = this.historyFloorMs();
    if (floor === null) return items;
    const DAY_MS = 24 * 60 * 60 * 1000;
    return items.filter((p) => {
      const t = Date.parse(p.t);
      return Number.isNaN(t) || t + DAY_MS > floor;
    });
  }

  /**
   * Apply the floor to a snapshot on the way OUT.
   *
   * Ingest-time pruning only fires when a device syncs, so a member who closed
   * their laptop keeps pre-floor activity on everyone else's dashboard
   * indefinitely. Clipping the read makes the floor a guarantee about what the
   * product SHOWS rather than a hope about who syncs. Because ingest reads
   * through here too, the clip also persists on that member's next write.
   */
  /**
   * Window aggregates are computed on the member's machine and cannot be
   * recomputed here, so a window is served only when it carries a `fromMs`
   * marker at or above the floor. Anything else — a client older than 1.5.1, or
   * a window whose range genuinely dips below the floor — is emptied.
   *
   * Emptying rather than dropping keeps the shape every consumer expects (KPI
   * tiles, Top projects, Cost by model) and shows zero instead of pre-floor
   * spend. The 24h grace is the same one the bucketed series use: the device
   * clamps in its own timezone, so an IST midnight boundary reads as the
   * previous day in UTC and would otherwise trip the check.
   */
  private windowsAboveHistoryFloor(windows: Windows): Windows {
    const floor = this.historyFloorMs();
    if (floor === null) return windows;
    const earliest = floor - 24 * 60 * 60 * 1000;
    const keep = (win: UsageWindow): UsageWindow =>
      typeof win.fromMs === 'number' && win.fromMs >= earliest ? win : emptyUsageWindow();
    const optional = (win?: UsageWindow) => (win ? keep(win) : win);
    return {
      ...windows,
      today: keep(windows.today),
      yesterday: keep(windows.yesterday),
      week: keep(windows.week),
      month: keep(windows.month),
      quarter: optional(windows.quarter),
      year: optional(windows.year),
      all: optional(windows.all),
      weekCalendar: optional(windows.weekCalendar),
      monthCalendar: optional(windows.monthCalendar),
    };
  }

  private clipToHistoryFloor(snap: DevSnapshot): DevSnapshot {
    return clipSnapshotToFloor(snap, this.historyFloorMs());
  }

  /**
   * Delete synced activity from a member's snapshot — a project, a date range,
   * or both. Admin-only. Used by the hidden purge panel and `pnpm rope:purge`.
   *
   * `excludeFuture` is what makes a project purge stick: sessions merge by id on
   * every sync and the desktop resends its whole since-historyFrom series on the
   * first heartbeat of a run, so a plain delete reappears within minutes.
   * Ingestion filters against `excludedProjects` (see the session_summaries
   * case), so the name has to go on that list to stay gone.
   *
   * Window totals are computed on the member's machine and cannot be recomputed
   * here, so a purge that left them alone kept showing the removed project's
   * spend in the KPI tiles and Top projects table — the purge looked like it had
   * silently failed. They are emptied instead, and repopulate from the next sync
   * of a client that honours the floor.
   */
  async purgeMemberData(
    actorId: string,
    input: { memberId: string; project?: string; before?: string; excludeFuture?: boolean },
  ): Promise<{
    ok: true;
    removed: { sessions: number; checkins: number; calls: number; trail: number };
    excludedProjects: string[];
    windowsStale: boolean;
  }> {
    if (!callerIsOrgStaff()) throw new ForbiddenException('Only an admin can purge member data');
    if (!input.project && !input.before) {
      throw new BadRequestException('Pass a project, a date, or both — nothing to purge otherwise');
    }
    const snap = await this.repo.getSnapshot(input.memberId);
    if (!snap) throw new NotFoundException('That member has no synced data yet');

    const beforeMs = input.before ? new Date(input.before).getTime() : null;
    if (input.before && Number.isNaN(beforeMs)) {
      throw new BadRequestException(`"${input.before}" is not a readable date`);
    }
    const projectKey = input.project?.trim().toLowerCase();
    // Same suffix tolerance as ingest, so purging "ropeteam-api" also removes
    // the rows an older desktop stored as "api" — and the project entity's
    // aliases catch renames the suffix rule cannot (date-stamped clones).
    const registry = new ProjectRegistry(await this.repo.listProjects());
    const purgeNames = projectKey ? new Set(registry.namesOf(projectKey)) : new Set<string>();
    const isProject = (p?: string) => !!projectKey && isExcludedProject(p, purgeNames);
    const isOlder = (iso?: string | null) =>
      beforeMs !== null && !!iso && new Date(iso).getTime() < beforeMs;

    // Keyed on LAST activity, matching the history floor: a session that opened
    // before the cutoff but is still being worked in is current data, not history.
    const sessions = snap.sessions.filter(
      (s) => !isProject(s.project) && !isOlder(s.endedAt ?? s.startedAt),
    );
    const checkins =
      beforeMs === null ? snap.checkins : snap.checkins.filter((c) => !isOlder(c.ts));
    const checkinCalls =
      beforeMs === null || !snap.checkinCalls
        ? snap.checkinCalls
        : snap.checkinCalls.filter((c) => !isOlder(c.ts));
    const trail = beforeMs === null ? snap.trail : snap.trail.filter((t) => !isOlder(t.t));
    const dailyTrail =
      beforeMs === null || !snap.dailyTrail
        ? snap.dailyTrail
        : snap.dailyTrail.filter((t) => !isOlder(t.t));

    const excluded = new Set(snap.excludedProjects ?? []);
    if (projectKey && input.excludeFuture !== false) excluded.add(projectKey);

    const removed = {
      sessions: snap.sessions.length - sessions.length,
      checkins: snap.checkins.length - checkins.length,
      calls: (snap.checkinCalls?.length ?? 0) - (checkinCalls?.length ?? 0),
      trail: snap.trail.length - trail.length,
    };

    const anythingRemoved =
      sessions.length !== snap.sessions.length ||
      checkins.length !== snap.checkins.length ||
      trail.length !== snap.trail.length;

    await this.repo.saveSnapshot({
      ...snap,
      sessions,
      checkins,
      checkinCalls,
      trail,
      dailyTrail,
      windows: anythingRemoved ? emptyWindows() : snap.windows,
      excludedProjects: excluded.size ? [...excluded] : undefined,
    });
    // The roster mirrors the snapshot, so a purge prunes it NOW — not on the
    // member's next sync, which may never come for a departed member.
    registry.setMemberActivity(input.memberId, sessions);
    for (const p of registry.changed()) await this.repo.saveProject(p);
    const keptAfterPurge = new Set(sessions.map((s) => s.sessionId));
    const purgedIds = snap.sessions
      .filter((s) => !keptAfterPurge.has(s.sessionId))
      .map((s) => s.sessionId);
    if (purgedIds.length) {
      await this.repo.deleteTranscripts(purgedIds);
      this.domainEvents?.emit(ROPETEAM_EVENTS.SESSIONS_DROPPED, {
        orgId: currentOrgId(),
        memberId: input.memberId,
        sessionIds: purgedIds,
      } satisfies SessionsDroppedEvent);
    }
    this.logger.log(
      `Purge by admin ${actorId} on ${input.memberId}: ` +
        `${removed.sessions} sessions, ${removed.checkins} check-ins` +
        (projectKey ? ` (project "${projectKey}")` : '') +
        (input.before ? ` (before ${input.before})` : ''),
    );
    return {
      ok: true,
      removed,
      excludedProjects: [...excluded],
      windowsStale: false,
    };
  }

  /** GET /devices — admin-only. Backs the device enrollment admin page: who's
   * enrolled, who isn't, so an admin can mint a token for anyone missing one. */
  async listAllDevices(actorId: string): Promise<RopeDevice[]> {
    if (!callerIsOrgStaff()) throw new ForbiddenException('Only an admin can list devices');
    return this.repo.listAllDevices();
  }

  // ── ingestion ───────────────────────────────────────────────────────────

  /**
   * POST /sync — signature/seq/skew already verified by DeviceSignatureGuard.
   * A duplicate retry (same memberId/deviceId/seq/contentHash) short-circuits
   * to an ack without reprocessing (idempotency, SYNC-PROTOCOL.md §4).
   */
  async acceptSync(
    ctx: RopeSyncContext,
    envelope: {
      memberId: string;
      deviceId: string;
      seq: number;
      issuedAt: string;
      payloadType: RopePayloadType;
      body: Record<string, unknown>;
      contentHash: string;
    },
  ): Promise<{ accepted: boolean; seq: number; transcriptSessions?: string[] }> {
    if (ctx.duplicateOf) return { accepted: true, seq: ctx.duplicateOf.seq };

    // The payload is applied below and then dropped. Keeping it verbatim for 90
    // days meant a second, admin-readable copy of every session title,
    // description and sub-task — and a retraction that had to reach thousands of
    // rows to take that copy back. What an audit trail needs is that the envelope
    // arrived, that it was this device's, and what shape it had: the identity and
    // `contentHash` below, plus a digest of the payload's sizes. Nothing to scrub,
    // because nothing sensitive is written.
    const event: RopeEvent = {
      id: `${envelope.memberId}:${envelope.deviceId}:${envelope.seq}`,
      memberId: envelope.memberId,
      deviceId: envelope.deviceId,
      seq: envelope.seq,
      issuedAt: envelope.issuedAt,
      payloadType: envelope.payloadType,
      digest: digestEnvelopeBody(envelope.body),
      contentHash: envelope.contentHash,
      receivedAt: new Date().toISOString(),
    };
    await this.repo.appendEvent(event);
    await this.repo.setLastSeq(envelope.memberId, envelope.deviceId, envelope.seq);
    // 'profile' writes the User record (avatar + display name), not the
    // periodic snapshot merge below — the web app renders both off the User
    // row. A rename additionally lands on the snapshot's own name copy inside
    // applyProfile, because reports and stories read that.
    if (envelope.payloadType === 'profile') {
      await this.applyProfile(ctx.orgId, envelope.memberId, envelope.body);
    } else if (envelope.payloadType === 'session_transcripts') {
      const transcriptSessions = await this.applyTranscripts(
        envelope.memberId,
        envelope.deviceId,
        envelope.body,
        ctx.orgId,
      );
      return { accepted: true, seq: envelope.seq, transcriptSessions };
    } else {
      await this.applyToSnapshot(
        envelope.memberId,
        envelope.payloadType,
        envelope.body,
        envelope.issuedAt,
        ctx.orgId,
      );
    }
    return { accepted: true, seq: envelope.seq };
  }

  /**
   * Apply a `profile` sync payload: set the member's display name and/or set
   * (or clear) their avatar on their User record. The device-signed path can't
   * reuse PATCH /me's DTO validation, so we re-check the same constraints here —
   * an empty avatar string clears the photo, anything else must be a base64
   * image data URL under the size cap; a name must be non-empty and within the
   * same length cap PATCH /me accepts (a rename never clears — the desktop
   * falls back locally instead of sending an empty name).
   */
  /**
   * Tier 2 ingest — every gate fails closed. The org knob is the per-org kill
   * switch; without the master key nothing stores rather than storing
   * plaintext; and a session the snapshot does not hold (private, excluded,
   * forgotten, below the history floor) has no door in — which is also what
   * bounds how far back conversations reach. Consent is on by default under
   * the org knob (ruled by Edo): a member opts OUT per device, and history
   * back to the floor ships — there is no per-member started-after date.
   */
  private async applyTranscripts(
    memberId: string,
    deviceId: string,
    body: Record<string, unknown>,
    orgId: string,
  ): Promise<string[]> {
    // The return value is the RECEIPT: the client advances a session's cursor
    // only when its id comes back, so a payload-wide drop (knob raced off,
    // key unset) never eats turns — they resend next tick. Per-session
    // refusals (not in the snapshot, flagged private) DO count as stored:
    // those turns must never resend, or a private session would wedge its
    // cursor forever.
    const stored: string[] = [];
    const org = await this.orgs.findById(orgId);
    if (org?.transcriptSync !== true) return stored;
    if (!transcriptCryptoConfigured()) {
      this.logger.warn('Transcript payload dropped — encryption is not configured');
      return stored;
    }
    const device = await this.repo.findDevice(memberId, deviceId);
    if (!device) return stored;
    // Consent is on by default under the org knob, and the device stamps a
    // consentAt on every payload — the 1970 sentinel when the member never
    // explicitly accepted. A payload with no parseable claim at all is still
    // refused; the turns resend once a conforming client sends one.
    const claimed = typeof body.consentAt === 'string' ? body.consentAt : '';
    const claimedMs = claimed ? Date.parse(claimed) : NaN;
    if (Number.isNaN(claimedMs)) return stored;
    // Record only a REAL accept for the "on since" copy — never the sentinel —
    // and heal a sentinel already stored when a later explicit accept arrives.
    if (claimedMs > 0) {
      const storedMs = device.transcriptConsentAt ? Date.parse(device.transcriptConsentAt) : NaN;
      if (Number.isNaN(storedMs) || storedMs <= 0 || claimedMs > storedMs) {
        device.transcriptConsentAt = new Date(claimedMs).toISOString();
        await this.repo.saveDevice(device);
      }
    }
    const snapshot = await this.repo.getSnapshot(memberId);
    const known = new Map((snapshot?.sessions ?? []).map((s) => [s.sessionId, s]));
    const rawSessions = Array.isArray(body.sessions)
      ? (body.sessions as Record<string, unknown>[]).slice(0, 40)
      : [];
    for (const raw of rawSessions) {
      if (!raw || typeof raw.sessionId !== 'string') continue;
      const session = known.get(raw.sessionId);
      if (!session) {
        stored.push(raw.sessionId);
        continue;
      }
      // A private flag that somehow reached the snapshot still refuses turns
      // — counted as stored, like every per-session refusal, so the client's
      // cursor advances instead of resending a conversation nobody will keep.
      if (session.private) {
        stored.push(raw.sessionId);
        continue;
      }
      const turns = normalizeTurns(raw.turns);
      if (turns.length) {
        await this.appendTranscriptTurns(orgId, memberId, session, turns, raw);
      }
      stored.push(raw.sessionId);
    }
    return stored;
  }

  private async appendTranscriptTurns(
    orgId: string,
    memberId: string,
    session: SessionSummary,
    turns: TranscriptTurn[],
    raw: Record<string, unknown>,
  ): Promise<void> {
    const sessionId = session.sessionId;
    const projectKey = session.project ? normalizeProjectKey(session.project) : undefined;
    const index = (await this.repo.getTranscriptIndex(sessionId)) ?? {
      id: `transcript-index:${sessionId}`,
      sessionId,
      memberId,
      projectKey,
      uuids: [],
      chunks: 0,
      omittedTurns: 0,
      updatedAt: new Date().toISOString(),
    };
    const seen = new Set(index.uuids);
    // The index saves AFTER the chunk writes, so a crash between the two
    // leaves stored turns the index does not know — re-read the tail so a
    // retry cannot double-append them.
    if (index.chunks > 0) {
      const tailChunk = (await this.repo.listTranscriptChunks(sessionId)).find(
        (c) => c.chunkIndex === index.chunks - 1,
      );
      if (tailChunk) {
        for (const t of decryptJson<TranscriptTurn[]>(orgId, tailChunk.enc)) seen.add(t.uuid);
      }
    }
    let fresh = turns.filter((t) => !seen.has(t.uuid));
    // Bounded per session: past the cap, new turns count as omitted rather
    // than growing the row set without limit.
    const room = MAX_STORED_TURNS - index.uuids.length;
    if (fresh.length > room) {
      index.omittedTurns += fresh.length - Math.max(0, room);
      fresh = room > 0 ? fresh.slice(0, room) : [];
    }
    const claimedOmitted = Number(raw.omittedTurns);
    if (Number.isFinite(claimedOmitted) && claimedOmitted > 0) {
      index.omittedTurns = Math.max(index.omittedTurns, Math.min(claimedOmitted, 100000));
    }
    if (!fresh.length) {
      await this.repo.saveTranscriptIndex({ ...index, updatedAt: new Date().toISOString() });
      return;
    }
    // Fill the tail chunk, then start new ones. The tail is decrypted to
    // append — the only write path that ever reads a chunk back.
    let chunkIndex = Math.max(0, index.chunks - 1);
    let current: TranscriptTurn[] = [];
    if (index.chunks > 0) {
      const tail = (await this.repo.listTranscriptChunks(sessionId)).find(
        (c) => c.chunkIndex === chunkIndex,
      );
      if (tail) current = decryptJson<TranscriptTurn[]>(orgId, tail.enc);
      if (current.length >= TURNS_PER_CHUNK) {
        chunkIndex += 1;
        current = [];
      }
    }
    const queue = [...fresh];
    while (queue.length) {
      while (current.length < TURNS_PER_CHUNK && queue.length) current.push(queue.shift()!);
      const now = new Date().toISOString();
      await this.repo.saveTranscriptChunk(
        {
          id: `transcript:${sessionId}:${chunkIndex}`,
          sessionId,
          memberId,
          projectKey,
          chunkIndex,
          turnCount: current.length,
          enc: encryptJson(orgId, current),
          createdAt: now,
          updatedAt: now,
        },
        // The chunk's searchable form — per-org keyed tokens, never raw
        // lexemes: a raw tsvector keeps word positions and reads back as the
        // conversation, which would void the encryption one column over.
        searchTokens(orgId, current.map((t) => t.text).join('\n')),
      );
      if (queue.length) {
        chunkIndex += 1;
        current = [];
      }
    }
    index.uuids = [...index.uuids, ...fresh.map((t) => t.uuid)];
    index.chunks = chunkIndex + 1;
    index.projectKey = projectKey ?? index.projectKey;
    await this.repo.saveTranscriptIndex({ ...index, updatedAt: new Date().toISOString() });
  }

  /**
   * The read door — the ONLY place a stored conversation decrypts. Visibility
   * is the same door as the session itself (getMemberSnapshot throws for a
   * stranger; private, forgotten and below-floor sessions are not in the
   * snapshot). Every read of someone else\'s conversation is logged, and the
   * member can see who looked.
   */
  async getSessionTranscript(
    actorId: string,
    memberId: string,
    sessionId: string,
  ): Promise<{ sessionId: string; turns: TranscriptTurn[]; omittedTurns: number }> {
    const snap = await this.getMemberSnapshot(actorId, memberId);
    const session = snap.sessions.find((x) => x.sessionId === sessionId);
    if (!session) throw new NotFoundException('No conversation is stored for that session');
    const orgId = currentOrgId();
    const org = await this.orgs.findById(orgId);
    if (org?.transcriptSync !== true) {
      throw new NotFoundException('Transcript sync is off for this organization');
    }
    const chunks = await this.repo.listTranscriptChunks(sessionId);
    if (!chunks.length) throw new NotFoundException('No conversation is stored for that session');
    const seenUuids = new Set<string>();
    const turns = chunks
      .flatMap((c) => decryptJson<TranscriptTurn[]>(orgId, c.enc))
      .filter((t) => (seenUuids.has(t.uuid) ? false : (seenUuids.add(t.uuid), true)));
    const index = await this.repo.getTranscriptIndex(sessionId);
    if (actorId !== memberId) {
      await this.repo.appendTranscriptAccess({
        id: `taccess:${sessionId}:${actorId}:${new Date().toISOString()}`,
        memberId,
        viewerId: actorId,
        sessionId,
        at: new Date().toISOString(),
        kind: 'view',
      });
    }
    return { sessionId, turns, omittedTurns: index?.omittedTurns ?? 0 };
  }

  /**
   * A few short excerpts from the member's OWN stored conversations, to ground
   * their OWN report or story — never a peer's. Empty unless transcript sync is
   * on for the org, and each session is skipped unless its stored index names
   * this same member (defence in depth — the caller already scopes to own
   * sessions). Only the head and tail chunk of a session decrypt, so a
   * months-long thread costs two reads, and the excerpt is a handful of
   * already-redacted turns, condensed and budget-capped. No access is logged
   * because a member reading their own work is not a peer read.
   */
  async getOwnTranscriptExcerpts(
    memberId: string,
    sessionIds: string[],
    budget: { perSession: number; total: number },
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!sessionIds.length || !transcriptCryptoConfigured()) return out;
    const orgId = currentOrgId();
    const org = await this.orgs.findById(orgId);
    if (org?.transcriptSync !== true) return out;
    return this.collectExcerpts(orgId, memberId, sessionIds, budget);
  }

  /**
   * The same excerpts, for a PEER's conversations, to ground a 1:1 prep a
   * manager is entitled to read. One extra gate on top of the own-only door:
   * the actor must be able to SEE the member — the same admin/teammate check
   * that governs the transcript view — or nothing comes back. Best-effort by
   * design: a member the actor cannot see yields an empty map instead of an
   * error, so enrichment never breaks the prep it grounds. This is not a human
   * opening the conversation, so it does not log a per-session view; instead,
   * when it actually grounds a prep, it leaves ONE coarse 'prep' row per member
   * per window — throttled by a window-keyed id — so the member still sees that
   * their recent work fed a 1:1, without a per-tick run flooding the trail.
   */
  async getVisibleTranscriptExcerpts(
    actorId: string,
    memberId: string,
    sessionIds: string[],
    budget: { perSession: number; total: number },
    actorRole: OrgRole | undefined,
    windowFrom: string,
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!sessionIds.length || !transcriptCryptoConfigured()) return out;
    if (actorId !== memberId && !callerIsOrgStaff(actorRole)) {
      const visible = await this.teams.listTeammateIds(actorId);
      if (!visible.has(memberId)) return out;
    }
    const orgId = currentOrgId();
    const org = await this.orgs.findById(orgId);
    if (org?.transcriptSync !== true) return out;
    const excerpts = await this.collectExcerpts(orgId, memberId, sessionIds, budget);
    if (excerpts.size && actorId !== memberId) {
      await this.logPrepGrounding(memberId, actorId, windowFrom);
    }
    return excerpts;
  }

  /**
   * One coarse audit row when a peer's stored work grounds a 1:1 prep. The id
   * is keyed to the window day, so repeated prep runs in the same window upsert
   * the same row — the member sees one 'prep' entry per window, not one per
   * tick. No sessionId: this reflects assembly across a window, not a read of a
   * single conversation.
   */
  private async logPrepGrounding(
    memberId: string,
    viewerId: string,
    windowFrom: string,
  ): Promise<void> {
    const day = windowFrom.slice(0, 10);
    await this.repo.appendTranscriptAccess({
      id: `taccess:prep:${memberId}:${viewerId}:${day}`,
      memberId,
      viewerId,
      sessionId: '',
      at: new Date().toISOString(),
      kind: 'prep',
    });
  }

  /**
   * Head-and-tail excerpt of each session, deduped, already-redacted and
   * budget-capped. A session is skipped unless its stored index names this
   * member — defence in depth, since every caller already scopes to sessions
   * it is allowed to read. Only the first and last chunk of a session decrypt,
   * so a months-long thread costs two reads.
   */
  private async collectExcerpts(
    orgId: string,
    memberId: string,
    sessionIds: string[],
    budget: { perSession: number; total: number },
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    // The floor is the excerpt door's own guard, not the caller's — a below-floor
    // session yields no excerpt however its id reached this list, the same clip
    // getMemberSnapshot applies to the view door. Prep evidence bypassing the
    // shared clip is exactly how pre-floor work leaked once.
    const floor = this.historyFloorMs();
    const snap = floor === null ? null : await this.repo.getSnapshot(memberId);
    const allowed = snap
      ? new Set(
          aboveFloor(snap.sessions ?? [], floor, (s) => s.endedAt ?? s.startedAt).map(
            (s) => s.sessionId,
          ),
        )
      : null;
    let remaining = Math.max(0, Math.floor(budget.total));
    for (const sessionId of sessionIds) {
      if (remaining <= 0) break;
      if (allowed && !allowed.has(sessionId)) continue;
      const index = await this.repo.getTranscriptIndex(sessionId);
      if (!index || index.memberId !== memberId) continue;
      const chunks = await this.repo.listTranscriptChunks(sessionId);
      if (!chunks.length) continue;
      const sorted = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
      const picked = sorted.length <= 2 ? sorted : [sorted[0], sorted[sorted.length - 1]];
      const seen = new Set<string>();
      const turns = picked
        .flatMap((c) => decryptJson<TranscriptTurn[]>(orgId, c.enc))
        .filter((t) => (seen.has(t.uuid) ? false : (seen.add(t.uuid), true)));
      const excerpt = excerptFromTurns(turns, Math.min(budget.perSession, remaining));
      if (excerpt) {
        out.set(sessionId, excerpt);
        remaining -= excerpt.length;
      }
    }
    return out;
  }

  /**
   * Every visible member's sessions for one project — the Work tab of a
   * project room. Tier-1 card fields only: no cost or token figures (a card
   * carries its owner's name, and money never sits beside a name), no shots,
   * no file sets. Floored like every read.
   */
  async getProjectWork(
    actorId: string,
    projectKey: string,
    actorRole?: OrgRole,
  ): Promise<{
    items: {
      ownerId: string;
      ownerName: string;
      session: Pick<
        SessionSummary,
        'sessionId' | 'title' | 'description' | 'project' | 'startedAt' | 'endedAt' | 'committed'
      >;
    }[];
  }> {
    // Every name the project has been seen under counts — a room minted
    // before a manifest rename keeps serving cards stored under either key.
    const registry = new ProjectRegistry(await this.repo.listProjects());
    const accepted = new Set(registry.namesOf(projectKey));
    const staff = callerIsOrgStaff(actorRole);
    const visible = staff ? null : await this.teams.listTeammateIds(actorId);
    const floor = this.historyFloorMs();
    const snapshots = await this.repo.listAllSnapshots();
    const items: {
      ownerId: string;
      ownerName: string;
      session: Pick<
        SessionSummary,
        'sessionId' | 'title' | 'description' | 'project' | 'startedAt' | 'endedAt' | 'committed'
      >;
    }[] = [];
    const ownerIds = snapshots
      .map((s) => s.id)
      .filter((id) => id === actorId || staff || visible!.has(id));
    const users = await this.users.findManyByIds(ownerIds);
    for (const snap of snapshots) {
      if (!(snap.id === actorId || staff || visible!.has(snap.id))) continue;
      const clipped = clipSnapshotToFloor(snap, floor);
      const user = users.get(snap.id);
      const ownerName =
        displayNameFrom(user?.name ?? snap.name, user?.email ?? snap.email) || snap.id;
      for (const s of clipped.sessions ?? []) {
        // Private sessions should never reach a snapshot; a hostile payload
        // that smuggles the flag in still never reaches a card.
        if (s.private) continue;
        if (!s.project || !accepted.has(normalizeProjectKey(s.project))) continue;
        items.push({
          ownerId: snap.id,
          ownerName,
          session: {
            sessionId: s.sessionId,
            title: s.title,
            description: s.description,
            project: s.project,
            startedAt: s.startedAt,
            endedAt: s.endedAt,
            committed: s.committed,
          },
        });
      }
    }
    items.sort((a, b) =>
      (b.session.endedAt ?? b.session.startedAt ?? '').localeCompare(
        a.session.endedAt ?? a.session.startedAt ?? '',
      ),
    );
    return { items: items.slice(0, 60) };
  }

  /**
   * The card-data context an agent answer may see — door-checked as the asker
   * (the same teammate rule as every snapshot read), floored, Tier-1 fields
   * only. One compact line per session or blocker: this is the pre-compressed
   * form BOTH agent paths get, the server prompt and the device fallback —
   * verbatim conversation turns never ride in agent context.
   */
  async buildMentionContext(actorId: string, actorRole?: OrgRole): Promise<{ lines: string[] }> {
    const staff = callerIsOrgStaff(actorRole);
    const visible = staff ? null : await this.teams.listTeammateIds(actorId);
    // The answer lands in a shared channel and cannot be scoped per reader —
    // so a hidden member's lines never enter it, even for their own manager
    // or an admin, whose PRIVATE reads rightly still include them.
    const hidden = await this.users.listHiddenFromPeers();
    const floor = this.historyFloorMs();
    const snapshots = (await this.repo.listAllSnapshots()).filter(
      (s) =>
        (s.id === actorId || staff || visible!.has(s.id)) &&
        (s.id === actorId || !hidden.has(s.id)),
    );
    const users = await this.users.findManyByIds(snapshots.map((s) => s.id));
    // Teammate-typed text goes in as ONE line per record — a newline inside a
    // title must not mint extra "records" for the model.
    const flat = (v: string | undefined, max: number) =>
      (v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    const rows: { at: string; line: string }[] = [];
    for (const snap of snapshots) {
      const clipped = clipSnapshotToFloor(snap, floor);
      const user = users.get(snap.id);
      const name = displayNameFrom(user?.name ?? snap.name, user?.email ?? snap.email) || snap.id;
      for (const s of clipped.sessions ?? []) {
        if (s.private) continue;
        const at = s.endedAt ?? s.startedAt ?? '';
        const title = flat(s.title, 120);
        if (!title) continue;
        const detail = flat(s.description, 140);
        rows.push({
          at,
          line:
            `${name} — ${title}` +
            (s.project ? ` [${flat(s.project, 60)}${s.committed ? ', committed' : ''}]` : '') +
            (at ? ` · ${at.slice(0, 10)}` : '') +
            (detail ? ` — ${detail}` : ''),
        });
      }
      for (const c of (clipped.checkins ?? []).filter((c) => c.type === 'blocker').slice(0, 3)) {
        rows.push({ at: c.ts, line: `${name} — blocker: ${flat(c.text, 200)}` });
      }
    }
    rows.sort((a, b) => b.at.localeCompare(a.at));
    return { lines: rows.slice(0, 60).map((r) => r.line) };
  }

  /** The project a member is on right now — their newest session that names one. */
  private newestProjectKeyOf(snap: DevSnapshot): string | null {
    let best: SessionSummary | null = null;
    for (const s of snap.sessions ?? []) {
      if (!s.project) continue;
      const at = s.endedAt ?? s.startedAt ?? '';
      if (!best || at > (best.endedAt ?? best.startedAt ?? '')) best = s;
    }
    return best?.project ? normalizeProjectKey(best.project) : null;
  }

  /**
   * Offer every recent stored blocker to the relay. Deliberately re-offered
   * on each sync rather than emitted once: "once" here would need a freshness
   * key, and any key disagrees with mergeCheckins' day-content dedupe in some
   * ordering (the save_checkin-tool vs recap-fallback race double-posted; a
   * blocker arriving before the member's first session was swallowed for
   * good). The chat side's persisted claim — day plus text — is the single
   * dedupe, so a re-offer is one point read and a blocker relays as soon as a
   * project exists to relay it into.
   */
  private emitRecentBlockers(orgId: string, memberId: string, snap: DevSnapshot): void {
    const projectKey = this.newestProjectKeyOf(snap);
    if (!projectKey) return;
    const cutoff = Date.now() - BLOCKER_RELAY_WINDOW_MS;
    for (const c of snap.checkins ?? []) {
      if (c.type !== 'blocker') continue;
      const at = Date.parse(c.ts);
      if (Number.isNaN(at) || at < cutoff) continue;
      this.domainEvents?.emit(ROPETEAM_EVENTS.BLOCKER_RAISED, {
        orgId,
        memberId,
        projectKey,
        ts: c.ts,
        text: c.text,
      } satisfies BlockerRaisedEvent);
    }
  }

  /** Who opened MY conversations — the member-visible half of access logging. */
  async getTranscriptViews(actorId: string): Promise<{
    views: {
      viewerId: string;
      viewerName: string;
      sessionId: string;
      at: string;
      kind: 'view' | 'prep';
    }[];
  }> {
    const rows = await this.repo.listTranscriptAccessForMember(actorId);
    const views = [];
    for (const r of rows) {
      // 'unblock' is an agent surfacing, not a human opening a conversation —
      // it belongs to the matcher's audit, not this who-viewed-me list.
      if (r.kind === 'unblock') continue;
      let viewerName = r.viewerId;
      try {
        const user = await this.users.findById(r.viewerId);
        viewerName = user.name ?? user.email;
      } catch {
        /* viewer since removed — the id is still an honest answer */
      }
      views.push({
        viewerId: r.viewerId,
        viewerName,
        sessionId: r.sessionId,
        at: r.at,
        kind: r.kind ?? 'view',
      });
    }
    return { views };
  }

  private async applyProfile(
    orgId: string,
    memberId: string,
    body: Record<string, unknown>,
  ): Promise<void> {
    // Name and avatar are the User fields and go first. A synced envelope is
    // idempotent-once: the seq has already advanced by the time we get here, so
    // if a malformed preference below threw, the retry would short-circuit as a
    // duplicate and the valid name/avatar would be lost for good. Committing them
    // before touching the preferences keeps a bad pref from costing a good rename.
    const patch: { name?: string; avatarDataUrl?: string } = {};
    const avatarDataUrl = body.avatarDataUrl;
    if (typeof avatarDataUrl === 'string') {
      if (
        avatarDataUrl !== '' &&
        (avatarDataUrl.length > AVATAR_MAX_LENGTH || !AVATAR_DATA_URL.test(avatarDataUrl))
      ) {
        throw new BadRequestException(
          'avatarDataUrl must be a base64 data URL for a png, jpeg, gif, or webp image under the size limit',
        );
      }
      patch.avatarDataUrl = avatarDataUrl;
    }
    if (typeof body.name === 'string') {
      const name = body.name.trim();
      if (!name || name.length > NAME_MAX_LENGTH) {
        throw new BadRequestException(
          `name must be a non-empty string of at most ${NAME_MAX_LENGTH} characters`,
        );
      }
      patch.name = name;
    }
    if (patch.name !== undefined || patch.avatarDataUrl !== undefined) {
      await this.users.updateProfile(memberId, patch);
      if (patch.name) await this.refreshSnapshotName(memberId, patch.name);
    }

    // Digest cadence and the matcher opt-out are per-org membership preferences,
    // not User fields — the device carries them on the same profile payload so a
    // member can set them from the app without a second door. They come last so a
    // rejected value here never rolls back the name/avatar already committed above.
    const prefs: { digestCadence?: DigestCadence; stuckMatchOptOut?: boolean } = {};
    if (body.digestCadence !== undefined) {
      const cadence = body.digestCadence;
      if (cadence !== 'off' && cadence !== 'daily' && cadence !== 'weekly') {
        throw new BadRequestException("digestCadence must be 'off', 'daily', or 'weekly'");
      }
      prefs.digestCadence = cadence;
    }
    if (body.stuckMatchOptOut !== undefined) {
      if (typeof body.stuckMatchOptOut !== 'boolean') {
        throw new BadRequestException('stuckMatchOptOut must be a boolean');
      }
      prefs.stuckMatchOptOut = body.stuckMatchOptOut;
    }
    if (prefs.digestCadence !== undefined || prefs.stuckMatchOptOut !== undefined) {
      await this.orgsService.updateMemberPreferences(orgId, memberId, prefs);
    }
  }

  /**
   * Persist a rename onto the member's snapshot — reports, 1:1 preps and the
   * team digest render the snapshot's own name copy, not the User record, so
   * a rename has to land there too.
   */
  private async refreshSnapshotName(memberId: string, name: string): Promise<void> {
    const snap = await this.repo.getSnapshot(memberId);
    if (snap && snap.name !== name) {
      await this.repo.saveSnapshot({ ...snap, name, initials: initialsOf(name) });
    }
  }

  /**
   * Renames arriving through doors this module never sees (web PATCH /me)
   * still have to reach the snapshot — a member whose device stopped syncing
   * keeps appearing in reports and the digest under their snapshot name.
   */
  @OnEvent(USER_EVENTS.RENAMED)
  async onUserRenamed(ev: UserRenamedEvent): Promise<void> {
    try {
      await this.refreshSnapshotName(ev.userId, ev.name);
    } catch {
      /* best-effort — the next ingest batch converges it anyway */
    }
  }

  private async ensureSnapshot(memberId: string): Promise<DevSnapshot> {
    const existing = await this.repo.getSnapshot(memberId);
    if (existing) return this.clipToHistoryFloor(existing);
    const user = await this.users.findById(memberId);
    const fresh: DevSnapshot = {
      id: memberId,
      name: user.name ?? user.email,
      role: user.role,
      initials: initialsOf(user.name ?? user.email),
      status: 'away',
      lastActivity: null,
      windows: emptyWindows(),
      live: null,
      trail: [],
      lastShot: null,
      sessions: [],
      checkins: [],
      checkinCalls: [],
      signals: {},
    };
    return this.repo.saveSnapshot(fresh);
  }

  private async applyToSnapshot(
    memberId: string,
    payloadType: RopePayloadType,
    body: Record<string, unknown>,
    issuedAt: string,
    /** The DEVICE's org, from the guard — never ambient scope, which this
     *  path does not establish, and never a request body. */
    orgId: string,
  ): Promise<void> {
    const snapshot = await this.ensureSnapshot(memberId);
    const next: DevSnapshot = { ...snapshot, lastActivity: issuedAt };

    switch (payloadType) {
      case 'session_summaries': {
        const rawSessions = Array.isArray(body.sessions)
          ? (body.sessions as Record<string, unknown>[])
          : [];
        const normalized = rawSessions
          .map(normalizeSession)
          .filter((s): s is SessionSummary => s !== null);
        // Excluded projects never enter the snapshot — matched against every
        // name the project has been seen under (namesOf is read-only), so an
        // exclusion recorded under an old clone name keeps sticking after a
        // manifest rename. The filter runs BEFORE any name is absorbed: a
        // purged project must never mutate the org-wide registry, or its name
        // could rename a shared project and land on every manager's screen.
        const registry = new ProjectRegistry(await this.repo.listProjects());
        // The member's own project→org assignment, REPLACED wholesale on every
        // batch that carries the field: their device recomputes the list each
        // sync, so a reverted assignment clears here too instead of refusing
        // the project forever. Kept apart from excludedProjects, which only an
        // admin purge writes and which replacement must never erase.
        if (Array.isArray(body.excludeProjects)) {
          const requested = (body.excludeProjects as unknown[])
            .filter((p): p is string => typeof p === 'string' && p.trim() !== '')
            .map((p) => p.trim().toLowerCase().slice(0, 200))
            .slice(0, MAX_MEMBER_EXCLUDED_PROJECTS)
            .sort();
          next.memberExcludedProjects = requested.length ? requested : undefined;
        }
        // The member's own routing edited from the web joins the same exclusion
        // set, so an 'off' holds the line here even while their desktop is
        // stale: new arrivals are refused and stored rows prune on this batch,
        // without waiting for the device to learn the rule. Read-only — ingest
        // never writes the map, or a stale device could overwrite a fresh edit.
        const membership = await this.memberships.findByOrgAndUser(orgId, memberId);
        const webOff = Object.entries(membership?.memberProjectSync ?? {})
          .filter(([, rule]) => rule === 'off')
          .map(([key]) => key);
        const excluded = new Set([
          ...(next.excludedProjects ?? []),
          ...(next.memberExcludedProjects ?? []),
          ...webOff,
        ]);
        const admitted = excluded.size
          ? normalized.filter(
              (s) => !registry.namesOf(s.project).some((n) => isExcludedProject(n, excluded)),
            )
          : normalized;
        // Canonical project identity at the door: observed names fold into
        // the project entity and every admitted session is rewritten to the
        // canonical name, so all read surfaces (and the Climb's exact-string
        // join) see one string per project. Self-heals on each member's sync.
        for (const s of admitted) {
          // `memberId` is the AUTHENTICATED device's member (DeviceSignatureGuard
          // set it from the verified envelope, never from the body), so when
          // this sync is the first to name a project, that member is recorded
          // as its founder. Naming an EXISTING project passes founderId along
          // but absorb ignores it — an established project's founder is fixed.
          if (s.project) s.project = registry.absorb(s.project, issuedAt, memberId).name;
        }
        // Tier 1½ never enters the store unless the org turned it on — the
        // client gates too, but the server holds the line whatever arrives.
        const org = await this.orgs.findById(orgId);
        const workDetailOn = org?.workDetail === true || org?.transcriptSync === true;
        if (!workDetailOn) {
          for (const s of admitted) s.files = undefined;
        }
        // Offload new shots to object storage before they ever reach a row.
        // Unconfigured, this is a no-op and the base64 stays inline.
        if (this.shots.configured) {
          await Promise.all(
            admitted.map(async (s) => {
              if (!s.shot?.dataUrl) return;
              const key = this.shots.key(orgId, memberId, s.sessionId, s.shot.ts);
              const stored = await this.shots.put(key, s.shot.dataUrl);
              // Upload failed → drop the shot rather than inline a payload the
              // deploy is explicitly configured not to store.
              s.shot = stored ? { ts: s.shot.ts, caption: s.shot.caption, key: stored } : undefined;
            }),
          );
        }
        const byId = new Map(next.sessions.map((s) => [s.sessionId, s]));
        // A shot is sent once and then omitted from the 3-minute batches to
        // keep them light — an incoming session without one must not erase
        // the copy a previous batch delivered.
        for (const s of admitted) {
          const prior = byId.get(s.sessionId);
          byId.set(s.sessionId, s.shot || !prior?.shot ? s : { ...s, shot: prior.shot });
        }
        // Retroactive privacy. The client excludes a private session at source,
        // but absence can never remove what a previous batch already stored —
        // sessions merge by id and nothing here ever pruned them. So the client
        // names them instead, and they go, whether they arrived in this batch or
        // months ago. Deleted after the merge, so an id in both lists still loses.
        const forget = normalizeForgetIds(body.forgetSessionIds);
        let forgotten = false;
        for (const id of forget) forgotten = byId.delete(id) || forgotten;
        // The floor is applied to the merged set, not just the incoming batch, so
        // moving the date forward also drops sessions stored under the old one.
        // The exclusion set prunes the merged set the same way: a project the
        // member reassigned to another org disappears from this one on their
        // next sync, without waiting for an admin purge.
        const floor = this.historyFloorMs();
        const merged = [...byId.values()]
          .filter(
            (s) =>
              !excluded.size ||
              !registry.namesOf(s.project).some((n) => isExcludedProject(n, excluded)),
          )
          .filter((s) => {
            if (floor === null) return true;
            const t = Date.parse(s.endedAt ?? s.startedAt ?? '');
            return Number.isNaN(t) || t >= floor;
          })
          .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
        const kept = merged.slice(0, MAX_SESSIONS_KEPT);
        // Every object whose session just left the snapshot — forgotten,
        // below the history floor, or simply aged past the cap — is deleted
        // here. This is the ONLY place sessions are dropped, so it is the
        // only place an orphan could be created.
        const keptIds = new Set(kept.map((s) => s.sessionId));
        const orphaned = next.sessions
          .filter((s) => s.shot?.key && !keptIds.has(s.sessionId))
          .map((s) => s.shot!.key!);
        if (orphaned.length) void this.shots.remove(orphaned);
        // A session leaving the snapshot takes its conversation with it —
        // retraction, the floor and the cap all pass through this one gate.
        // The chat side listens and retires the session's thread too.
        const droppedIds = next.sessions
          .filter((s) => !keptIds.has(s.sessionId))
          .map((s) => s.sessionId);
        if (droppedIds.length) {
          await this.repo.deleteTranscripts(droppedIds);
          this.domainEvents?.emit(ROPETEAM_EVENTS.SESSIONS_DROPPED, {
            orgId,
            memberId,
            sessionIds: droppedIds,
          } satisfies SessionsDroppedEvent);
        }
        next.sessions = kept;
        // Stored rows self-heal — canonical names, and captions written by
        // older builds shed their raw prompt/command text — then this member's
        // roster entries mirror what the snapshot actually holds, so privacy,
        // retraction, the floor and the session cap prune the roster for free.
        for (const s of next.sessions) {
          const canonName = registry.canonicalName(s.project);
          if (canonName && canonName !== s.project) s.project = canonName;
          if (s.shot && s.shot.caption !== safeShotCaption(s.shot.caption)) {
            s.shot = { ...s.shot, caption: safeShotCaption(s.shot.caption) };
          }
          // An org that turns work detail OFF takes stored rows with it —
          // revocation must not wait for each session to be resent.
          if (!workDetailOn && s.files) s.files = undefined;
        }
        registry.setMemberActivity(memberId, next.sessions);
        // Legacy projects (created before `createdBy` existed) get a founder
        // stamped only where it is unambiguous — a solo project's sole member.
        // Safe and idempotent; see ProjectRegistry.backfillSoleFounder.
        registry.backfillSoleFounder();
        for (const p of registry.changed()) await this.repo.saveProject(p);
        // The chat side turns this into a quiet 'work' stream ping — card
        // summaries only, never turns — so an open project room refreshes.
        // Only sessions that SURVIVED into the snapshot announce: a session
        // forgotten in this same batch, below the floor or aged past the cap
        // holds no card, so its room has nothing new to show.
        const arrivedKeys = [
          ...new Set(
            admitted
              .filter((s) => keptIds.has(s.sessionId))
              .map((s) => (s.project ? normalizeProjectKey(s.project) : null))
              .filter((k): k is string => !!k),
          ),
        ];
        if (arrivedKeys.length) {
          this.domainEvents?.emit(ROPETEAM_EVENTS.WORK_ARRIVED, {
            orgId,
            projectKeys: arrivedKeys,
          } satisfies WorkArrivedEvent);
        }
        // Deterministic collision check, no model: this member's fresh areas
        // against everyone else's, only for projects this batch touched. Files
        // exist only when the org runs workDetail, so the whole check is off
        // with the knob. One-vs-others, never all-pairs — this runs inside a
        // sync request every three minutes, and O(members²) here would pay
        // quadratically for O(members) results. The chat side dedupes per
        // pair per week and posts.
        if (workDetailOn && arrivedKeys.length && admitted.some((s) => s.files?.edited?.length)) {
          try {
            const weekFrom = digestWindowFrom(org?.timezone);
            const arrived = new Set(arrivedKeys);
            const inArrived = (s: SessionSummary) =>
              !!s.project && arrived.has(normalizeProjectKey(s.project));
            const snaps = (await this.repo.listAllSnapshots()).map((s) => ({
              id: s.id,
              sessions: (s.id === memberId ? next.sessions : (s.sessions ?? [])).filter(inArrived),
            }));
            const fps = areaFingerprints(snaps, Date.parse(weekFrom));
            const mine = fps.filter((f) => f.memberId === memberId);
            const overlaps = mine.flatMap((m) =>
              fps
                .filter((f) => f.memberId !== memberId && f.project === m.project)
                .map((f) => overlapOf(m, f)),
            );
            const byProject = new Map<string, CollisionDetectedEvent['pairs']>();
            for (const o of collisionPairs(overlaps)) {
              const key = normalizeProjectKey(o.project);
              const list = byProject.get(key) ?? [];
              list.push({ a: o.a, b: o.b, sharedDirs: o.sharedDirs.slice(0, 4) });
              byProject.set(key, list);
            }
            for (const [projectKey, pairs] of byProject) {
              this.domainEvents?.emit(ROPETEAM_EVENTS.COLLISION_DETECTED, {
                orgId,
                projectKey,
                windowFrom: weekFrom,
                pairs,
              } satisfies CollisionDetectedEvent);
            }
          } catch (err) {
            // A heads-up that cannot be computed must never fail the sync.
            this.logger.warn(
              `Collision check failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        // "Latest build" for real synced members — derived from the kept
        // sessions, so the floor, private exclusion and retraction all apply
        // to it for free.
        let newest: DevSnapshot['lastShot'] = null;
        for (const s of next.sessions) {
          if (s.shot && (!newest || s.shot.ts > (newest.ts ?? '')))
            newest = {
              ts: s.shot.ts,
              sessionId: s.sessionId,
              caption: s.shot.caption,
              // Whichever form the shot is stored in — key in R2, bytes in dev.
              ...(s.shot.key ? { key: s.shot.key } : { dataUrl: s.shot.dataUrl }),
            };
        }
        if (newest) next.lastShot = newest;
        else if (
          next.lastShot &&
          next.lastShot.caption !== safeShotCaption(next.lastShot.caption)
        ) {
          // No shot in the kept rows to rebuild from — heal the stale one.
          next.lastShot = { ...next.lastShot, caption: safeShotCaption(next.lastShot.caption) };
        }
        // Prefer the windows the app sends: it buckets by *record* timestamp over its
        // full local history, so a long-running session still counts toward today, and
        // `prompts`/`words` are real counts from the input log. `recomputeWindows` is
        // the fallback for apps predating the field — see its caveats.
        next.windows = normalizeWindows(body.windows) ?? recomputeWindows(next.sessions);
        // Cost/tokens split by Claude model — the desktop app prices each record
        // locally and ships only the rolled-up totals (no prompt content).
        if (Array.isArray(body.models)) {
          next.models = (body.models as Record<string, unknown>[])
            .map(normalizeModelUsage)
            .filter((m): m is ModelUsage => m !== null);
        }
        if (typeof body.privateSessionCount === 'number')
          next.privateSessionCount = body.privateSessionCount;
        if (typeof body.privateTotalCostUsd === 'number')
          next.privateTotalCostUsd = body.privateTotalCostUsd;
        if (forget.size) {
          // The live sitting and the last screenshot name a session too, and the
          // one you are sitting in is the likeliest to be marked private. A
          // heartbeat would clear a live it no longer sends — but only if the app
          // is still running, so don't wait for it.
          if (next.live && forget.has(next.live.sessionId)) {
            next.live = null;
            forgotten = true;
          }
          if (next.lastShot?.sessionId && forget.has(next.lastShot.sessionId)) {
            next.lastShot = null;
            forgotten = true;
          }
          // Artifacts that cite their sessions are matched exactly, so this runs
          // on every batch: it is self-limiting (once the report is gone nothing
          // matches) and it catches a report whose session has since aged past
          // MAX_SESSIONS_KEPT, which "we deleted something just now" would miss.
          const retracted = await this.forgetFromReports(memberId, forget);
          for (const title of await this.forgetFromDigests(forget)) retracted.add(title);
          await this.forgetAdjustments(memberId, retracted);
          await this.forgetFromProjectDocs(forget);

          // Everything below is either model prose that cites nothing or an
          // aggregate the server cannot recompute, so retraction means dropping
          // it wholesale — safe once per change to the member's private list, and
          // ruinous every three minutes. `forgetHash` is that "once".
          const hash = forgetHashOf(forget);
          if (hash !== next.forgetHash || forgotten) {
            // Per-project cost and tokens the server can only take on trust: it
            // never sees the usage records behind them, so it cannot check that
            // the aggregates arriving beside this list were rebuilt without the
            // session. Emptied for the same reason the history-floor purge empties
            // them, and refilled by the next batch three minutes later.
            next.windows = emptyWindows();
            // Hourly/daily buckets are token and cost totals that included the
            // retracted session, and unlike the windows they MERGE rather than
            // replace — the device only re-asserts the full series on a restart
            // or its 6-hourly self-heal, so waiting for it would leave the spend
            // on the charts until then.
            next.trail = [];
            if (next.dailyTrail) next.dailyTrail = [];
            await this.forgetNarratives(memberId);
            // The member's Napster knowledge base holds session titles and
            // descriptions verbatim (napster-kb-sync's activityMd). It is rebuilt
            // from this snapshot, so a resync is what removes the copy that
            // already left for a third party.
            this.kbSync.scheduleMemberSync(memberId);
            // Stamped only once any pre-digest envelope copies are gone — an
            // unfinished pass clears the stamp so the next batch resumes it
            // instead of declaring the retraction done.
            next.forgetHash = (await this.digestLegacyEvents(memberId)) ? hash : undefined;
          }
        }
        break;
      }
      case 'checkins': {
        const rawCheckins = Array.isArray(body.checkins)
          ? (body.checkins as Record<string, unknown>[])
          : [];
        const normalized = rawCheckins
          .map(normalizeCheckin)
          .filter((c): c is Checkin => c !== null);
        // The desktop app resends its whole local check-in history on every
        // sync tick (by design, for offline resilience), not just what's new
        // since last time — so the same entries arrive repeatedly. mergeCheckins
        // dedupes the WHOLE merged set (existing + incoming), both exact matches
        // and near-duplicates from the save_checkin-tool/recap-fallback race
        // (see its doc comment) — not just the incoming batch against what's
        // already stored, so snapshots that already picked up repeats before
        // this existed also collapse back down.
        next.checkins = this.aboveHistoryFloor(
          mergeCheckins(next.checkins, normalized),
          (c) => c.ts,
        );
        // Recent blockers surface in the member's project room. The chat
        // side holds the persisted dedupe, so the whole-history resend is
        // exactly what makes the relay reliable, not a hazard.
        this.emitRecentBlockers(orgId, memberId, next);
        break;
      }
      case 'checkin_calls': {
        const rawCalls = Array.isArray(body.calls) ? (body.calls as Record<string, unknown>[]) : [];
        const normalized = rawCalls
          .map(normalizeCheckinCall)
          .filter((c): c is CheckinCall => c !== null);
        // Merge by id (idempotent re-sync), newest first, capped.
        const byId = new Map((next.checkinCalls ?? []).map((c) => [c.id, c]));
        const prevIds = new Set(byId.keys());
        for (const c of normalized) byId.set(c.id, c);
        next.checkinCalls = this.aboveHistoryFloor([...byId.values()], (c) => c.ts)
          .sort((a, b) => b.ts.localeCompare(a.ts))
          .slice(0, MAX_CHECKIN_CALLS_KEPT);
        // A genuinely NEW call (not the throttled batch re-sending known ones)
        // refreshes the member's knowledge collection — debounced, best-effort.
        if (normalized.some((c) => !prevIds.has(c.id))) {
          this.kbSync.scheduleMemberSync(memberId);
        }
        break;
      }
      case 'progress_story': {
        // The member's OWN device generated this Individual Progress Story
        // locally (on the user's own key) and pushed the finished narrative —
        // the server does NOT run the story LLM for synced stories. Store it in
        // the story cache keyed by (member, windowFrom); managers read it back
        // via StoryService. A story push carries no session/check-in data, so
        // it must NOT touch the member snapshot (in particular lastActivity) —
        // save the story and return early, skipping saveSnapshot below.
        const narrative = typeof body.narrative === 'string' ? body.narrative.trim() : '';
        if (narrative) {
          const from =
            typeof body.windowFrom === 'string' && body.windowFrom
              ? body.windowFrom
              : '1970-01-01T00:00:00.000Z';
          const to = typeof body.windowTo === 'string' && body.windowTo ? body.windowTo : issuedAt;
          const ev = body.evidence as
            { sessions?: number; checkins?: number; checkinCalls?: number } | undefined;
          const story: ProgressStory = {
            id: `${memberId}:${from}`,
            memberId,
            generatedByUserId: memberId, // self-generated on the member's device
            windowFrom: from,
            windowTo: to,
            windowLabel: typeof body.windowLabel === 'string' ? body.windowLabel : undefined,
            narrative: narrative.slice(0, 4000),
            model: typeof body.model === 'string' ? body.model : 'device',
            evidence: ev
              ? {
                  sessions: Number(ev.sessions) || 0,
                  checkins: Number(ev.checkins) || 0,
                  checkinCalls: Number(ev.checkinCalls) || 0,
                }
              : undefined,
            createdAt:
              typeof body.createdAt === 'string' && body.createdAt
                ? body.createdAt
                : new Date().toISOString(),
          };
          await this.repo.saveStory(story);
        }
        return;
      }
      case 'signals': {
        // Client-computed judgment signals — stored as-is, never derived server-side.
        next.signals = { ...next.signals, ...(body as JudgmentSignals) };
        break;
      }
      case 'heartbeat': {
        // A heartbeat is the authoritative "what's live right now" — no live
        // sitting in it means there ISN'T one, so clear any stale leftover
        // (previously a finished session lingered as "working on X" forever).
        next.live = body.live && typeof body.live === 'object' ? (body.live as LiveSitting) : null;
        if (Array.isArray(body.trail)) {
          const incoming = toTrailPoints(body.trail);
          if (body.trailFull === true) {
            // Complete since-historyFrom series (first heartbeat of a run /
            // periodic self-heal) — REPLACE, the authoritative correction.
            next.trail = incoming.slice(-MAX_TRAIL_POINTS);
          } else {
            // Steady-state: only recent hourly buckets — MERGE by hour key
            // (incoming wins), preserving the backfilled history.
            const byT = new Map(next.trail.map((p) => [p.t, p]));
            for (const p of incoming) byT.set(p.t, p);
            next.trail = [...byT.values()]
              .sort((a, b) => a.t.localeCompare(b.t))
              .slice(-MAX_TRAIL_POINTS);
          }
        } else if (typeof body.tokensSinceLast === 'number') {
          // Legacy clients: incremental per-heartbeat append.
          const point: TrailPoint = { t: issuedAt, tok: body.tokensSinceLast as number };
          next.trail = [...next.trail, point].slice(-MAX_TRAIL_POINTS);
        }
        // Daily-bucketed twin — the device always sends its complete daily
        // series (it's small, at most MAX_DAILY_TRAIL_POINTS days), so this
        // is always a wholesale REPLACE, same as a full hourly-trail
        // refresh. Drives the long-range (Quarter/Year/All Time) charts.
        if (Array.isArray(body.dailyTrail)) {
          next.dailyTrail = toTrailPoints(body.dailyTrail).slice(-MAX_DAILY_TRAIL_POINTS);
        }
        // Story-generator health — tiny, so a manager can see whether this
        // member's machine is generating stories (and why not: e.g. no Claude
        // binary) instead of just seeing "not generated yet".
        if (body.storyGen && typeof body.storyGen === 'object') {
          const sg = body.storyGen as Record<string, unknown>;
          next.storyGen = {
            binary: sg.binary === 'found' ? 'found' : 'missing',
            lastAt: typeof sg.lastAt === 'number' ? sg.lastAt : 0,
            lastWindow: typeof sg.lastWindow === 'string' ? sg.lastWindow.slice(0, 40) : '',
            lastOutcome: typeof sg.lastOutcome === 'string' ? sg.lastOutcome.slice(0, 60) : '',
          };
        }
        // Report-generator health, same four whitelisted fields — so a manager
        // can see why a member's REPORT isn't appearing, not just their story.
        if (body.reportGen && typeof body.reportGen === 'object') {
          const rg = body.reportGen as Record<string, unknown>;
          next.reportGen = {
            binary: rg.binary === 'found' ? 'found' : 'missing',
            lastAt: typeof rg.lastAt === 'number' ? rg.lastAt : 0,
            lastWindow: typeof rg.lastWindow === 'string' ? rg.lastWindow.slice(0, 40) : '',
            lastOutcome: typeof rg.lastOutcome === 'string' ? rg.lastOutcome.slice(0, 60) : '',
          };
        }
        // Project-doc generator health — same shape, so a stalled doc loop is
        // visible instead of silent (the quota-dead titler lesson).
        if (body.docGen && typeof body.docGen === 'object') {
          const dg = body.docGen as Record<string, unknown>;
          next.docGen = {
            binary: dg.binary === 'found' ? 'found' : 'missing',
            lastAt: typeof dg.lastAt === 'number' ? dg.lastAt : 0,
            lastTarget: typeof dg.lastTarget === 'string' ? dg.lastTarget.slice(0, 160) : '',
            lastOutcome: typeof dg.lastOutcome === 'string' ? dg.lastOutcome.slice(0, 60) : '',
          };
        }
        // The zone this member's report days are measured in — adopted with
        // the sticky rule so a layover doesn't reshuffle their buckets.
        if (typeof body.timezone === 'string') {
          const tz = nextTimezone(
            { timezone: next.timezone, timezoneCandidate: next.timezoneCandidate },
            body.timezone,
            issuedAt,
          );
          next.timezone = tz.timezone;
          if (tz.timezoneCandidate) next.timezoneCandidate = tz.timezoneCandidate;
          else delete next.timezoneCandidate;
        }
        break;
      }
    }

    next.status = statusFromLastActivity(next.lastActivity, next.live);
    // Also applied on read, but that only hides these — a client too old to clamp
    // its own aggregates re-uploads pre-floor spend on every heartbeat, so without
    // this the rows come straight back after a purge.
    next.windows = this.windowsAboveHistoryFloor(next.windows);
    // The stored name copy converges to the User record on every batch, so a
    // rename from any door (device profile push, web PATCH /me) eventually
    // reaches the raw-snapshot readers (reports, preps, digest) instead of
    // staying frozen at snapshot creation.
    try {
      const user = await this.users.findById(memberId);
      next.name = user.name ?? user.email;
      next.initials = initialsOf(next.name);
    } catch {
      /* user deleted — keep the stored name */
    }
    await this.repo.saveSnapshot(next);
  }

  /**
   * Drop any cached work report that cites a forgotten session as evidence, and
   * return the titles of the items that cited it.
   *
   * A report is a cache over the snapshot, and both its item prose and its
   * headline were written from a prompt that carried the session's title and
   * sub-tasks — so stripping the id out of `evidence.sessionIds` would leave a
   * description of private work behind while looking clean. Dropping the whole
   * report is the only version that keeps the promise; it regenerates from the
   * cleaned evidence on the member's next pass (or the server's, with a key).
   *
   * The line drawn here is CITATION, not "any report from that period": items
   * carry the ids they were derived from by design, and a session the grader
   * thought worth no item is a session whose content is not in the report.
   */
  private async forgetFromReports(memberId: string, forget: Set<string>): Promise<Set<string>> {
    const titles = new Set<string>();
    for (const report of await this.repo.listReportsForMember(memberId)) {
      const cited = report.items.filter((i) =>
        (i.evidence?.sessionIds ?? []).some((id) => forget.has(id)),
      );
      if (cited.length === 0) continue;
      for (const item of cited) titles.add(item.title);
      await this.repo.deleteReport(memberId, report.windowFrom, report.windowLabel);
      this.logger.log(
        `Dropped ${memberId}'s work report for ${report.windowFrom} — it cited a session now marked private`,
      );
    }
    return titles;
  }

  /**
   * Same, for the team digest — which holds a RE-SCORED copy of the member's
   * item, complete with its bullets and its share of the spend, and rolls that
   * cost into `spendByImpact` and `projects` where no edit could unpick it.
   *
   * Every window is checked, not just the current one, and the match is on the
   * session id alone rather than on the item's `memberId`: the id is what was
   * retracted, and the stamp beside it is model-supplied.
   */
  private async forgetFromDigests(forget: Set<string>): Promise<Set<string>> {
    const titles = new Set<string>();
    for (const digest of await this.repo.listAllDigests()) {
      const cited = digest.items.filter((i) =>
        (i.evidence?.sessionIds ?? []).some((id) => forget.has(id)),
      );
      if (cited.length === 0) continue;
      for (const item of cited) titles.add(item.title);
      await this.repo.deleteDigest(digest.windowFrom);
      this.logger.log(
        `Dropped the team digest for ${digest.windowFrom} — an item cited a session now marked private`,
      );
    }
    return titles;
  }

  /**
   * Same, for the project docs. A decision entry citing ONLY forgotten sessions
   * is dropped whole; an entry with surviving citations just loses the pruned
   * ids. The doc itself is marked stale rather than deleted — a PRD's prose
   * cannot be excised sentence-by-sentence, so the next generation pass rewrites
   * it from the cleaned evidence, and `stale` bypasses the age cooldown so that
   * happens at the first opportunity.
   */
  private async forgetFromProjectDocs(forget: Set<string>): Promise<void> {
    for (const doc of await this.repo.listProjectDocs()) {
      const citedHit = (doc.citedSessionIds ?? []).some((id) => forget.has(id));
      const entryHit = (doc.entries ?? []).some((e) => e.sessionIds.some((id) => forget.has(id)));
      if (!citedHit && !entryHit) continue;
      const entries = (doc.entries ?? [])
        .map((e) => ({ ...e, sessionIds: e.sessionIds.filter((id) => !forget.has(id)) }))
        .filter(
          (e, i) => e.sessionIds.length > 0 || (doc.entries?.[i]?.sessionIds.length ?? 0) === 0,
        );
      await this.repo.saveProjectDoc({
        ...doc,
        entries: doc.kind === 'decisions' ? entries : doc.entries,
        citedSessionIds: (doc.citedSessionIds ?? []).filter((id) => !forget.has(id)),
        stale: true,
      });
      // The displaced revision cites the same sessions and cannot be pruned —
      // it exists only for a diff view, so it goes rather than lingering.
      await this.repo.deletePrevProjectDoc(doc.projectKey, doc.kind);
      this.logger.log(
        `Marked ${doc.projectKey}'s ${doc.kind} stale — it cited a session now marked private`,
      );
    }
  }

  /**
   * A manager's score override or acknowledgement keeps the item's title, which
   * is a model's description of the work — so an adjustment on an item that came
   * from a retracted session outlives every artifact that item appeared in.
   *
   * Narrowed to the titles just dropped, not to everything of the member's: this
   * deletes a clear-time measurement and un-handles a need, which is the right
   * price for work whose consent was withdrawn and the wrong one for the rest.
   */
  private async forgetAdjustments(memberId: string, titles: Set<string>): Promise<void> {
    if (titles.size === 0) return;
    for (const adj of await this.repo.listAdjustments()) {
      if (adj.memberId !== memberId || !titles.has(adj.itemTitle)) continue;
      await this.repo.deleteAdjustment(adj.itemKey);
      this.logger.log(
        `Dropped a manager adjustment on "${adj.itemTitle}" — the work behind it is now private`,
      );
    }
  }

  /**
   * Drop the member's progress stories and 1:1 prep cards.
   *
   * Neither cites a session, and both are written from an evidence block
   * carrying session titles, descriptions and sub-task summaries — so there is
   * nothing to match on and no way to excise one sentence about one session from
   * a paragraph about a fortnight. Wholesale, across every window, and they
   * regenerate from the cleaned snapshot on the next pass.
   */
  private async forgetNarratives(memberId: string): Promise<void> {
    const stories = await this.repo.listStoriesForMember(memberId);
    for (const story of stories) await this.repo.deleteStory(memberId, story.windowFrom);
    const preps = await this.repo.listPrepsForMember(memberId);
    for (const prep of preps) await this.repo.deletePrep(memberId, prep.windowFrom);
    if (stories.length || preps.length) {
      this.logger.log(
        `Dropped ${stories.length} progress ${stories.length === 1 ? 'story' : 'stories'} and ` +
          `${preps.length} prep ${preps.length === 1 ? 'card' : 'cards'} for ${memberId} — ` +
          'narratives cannot be edited around a session that is no longer shared',
      );
    }
  }

  /**
   * Digest any of this member's envelopes still holding a verbatim body.
   *
   * Ingest stopped writing bodies, and `rope:digest-events` rewrites the rows
   * that predate that — but a retraction cannot wait to find out whether an
   * operator ran it. A member asking for a session back is exactly when the old
   * copy has to go, so it goes wholesale: the body of a shared session is content
   * we have decided not to keep either, and digesting is one rule instead of a
   * second definition of "names that session".
   *
   * Returns false when the pass ran out of budget with rows still standing. The
   * caller leaves the snapshot unstamped on false and the next batch resumes.
   */
  private async digestLegacyEvents(memberId: string): Promise<boolean> {
    let done = 0;
    while (done < MAX_LEGACY_DIGEST_REWRITES) {
      const page = await this.repo.listEventsWithStoredBody(memberId, LEGACY_DIGEST_PAGE);
      if (page.length === 0) return true;
      for (const { body, ...rest } of page) {
        await this.repo.saveDigestedEvent({ ...rest, digest: digestEnvelopeBody(body ?? {}) });
      }
      done += page.length;
      this.logger.log(`Digested ${page.length} pre-digest sync envelopes for ${memberId}`);
    }
    this.logger.warn(
      `Stopped after digesting ${done} envelopes for ${memberId} — more remain, resuming on the next batch`,
    );
    return false;
  }

  // ── reads ───────────────────────────────────────────────────────────────
  // There's no blanket "can view team" gate anymore: the snapshot SCOPING is
  // the permission (admin = all, manager = managed teams + self, member =
  // self) — see getTeamSnapshot.

  /**
   * GET /snapshot — SCOPED server-side to what the actor may see, and open to
   * any signed-in member (the scope is the permission):
   *   admin        → everyone using the app (panel-wide role)
   *   team manager → members of teams they MANAGE, plus themselves
   *   plain member → everyone they SHARE A TEAM WITH, plus themselves
   * Team roles are per-team: managing Team A grants nothing in Team B. The
   * client team switcher only narrows within what's returned here — it never
   * widens it.
   */
  async getTeamSnapshot(actorId: string, explicitRole?: OrgRole): Promise<TeamSnapshot> {
    let all = await this.repo.listAllSnapshots();
    // `explicitRole` is the device door's role (resolved by DeviceSignatureGuard
    // from the membership); JWT requests omit it and the ambient scope answers.
    if (!callerIsOrgStaff(explicitRole)) {
      const visible = await this.teams.listTeammateIds(actorId);
      all = all.filter((s) => visible.has(s.id));
    }

    const team: Record<string, DevSnapshot> = {};
    const rollup: Rollup = {
      memberCount: all.length,
      activeNow: 0,
      idle: 0,
      away: 0,
      today: { cost: 0, tokens: 0, requests: 0, prompts: 0 },
      week: { cost: 0, tokens: 0 },
    };
    for (const raw of all) {
      // Status is stamped at the member's LAST sync and freezes there — a
      // laptop that went to sleep at 10 PM would stay "active" forever.
      // Recompute from lastActivity at read time so the dot is honest.
      // Name/email are refreshed from the User record too: the snapshot's
      // name froze at creation, before many members set a display name.
      const live = freshLive(raw.live);
      const snap: DevSnapshot = withLeverageRatio({
        ...this.clipToHistoryFloor(raw),
        live,
        status: statusFromLastActivity(raw.lastActivity, live),
      });
      try {
        const user = await this.users.findById(raw.id);
        // Removed (UsersService.removeUser resets status to 'pending') — skip
        // them entirely rather than showing a stale snapshot. Read-time only,
        // nothing stored changes, so this is automatically symmetric: log
        // back in (status flips to 'active') and the very next read includes
        // them again, no separate restore step.
        if (user.status !== 'active') continue;
        snap.name = user.name ?? user.email;
        snap.email = user.email;
        snap.managerId = user.managerId ?? null;
        snap.avatarDataUrl = user.avatarDataUrl;
      } catch {
        /* user deleted — keep the stored name */
      }
      // The team read loads EVERY member — carrying each session's shot here
      // would multiply the payload for a view that never renders one. Strip
      // them and sign only `lastShot`, which the Overview member card shows.
      // File sets stay server-side too: they are digest evidence, and no
      // client surface renders them yet — a door opens deliberately or not
      // at all.
      snap.sessions = snap.sessions.map((sess) =>
        sess.shot || sess.files ? { ...sess, shot: undefined, files: undefined } : sess,
      );
      if (snap.lastShot?.key) {
        const url = await this.shots.presign(snap.lastShot.key);
        snap.lastShot = url ? { ...snap.lastShot, url } : { ...snap.lastShot, key: undefined };
      }
      team[snap.id] = snap;
      if (snap.status === 'active') rollup.activeNow++;
      else if (snap.status === 'idle') rollup.idle++;
      else rollup.away++;
      rollup.today.cost += snap.windows.today.cost;
      rollup.today.tokens += snap.windows.today.tokens;
      rollup.today.requests += snap.windows.today.requests;
      rollup.today.prompts += snap.windows.today.prompts;
      rollup.week.cost += snap.windows.week.cost;
      rollup.week.tokens += snap.windows.week.tokens;
    }

    return {
      protocol: 'rope-team/1',
      generatedAt: new Date().toISOString(),
      rollup,
      team,
      anchors: [], // anchors ship in a later phase — explicit nomination/adoption tracking
    };
  }

  /** GET /members/:userId — single drill-down. Admin/manager, or the member themself. */
  async getMemberSnapshot(actorId: string, userId: string): Promise<DevSnapshot> {
    if (actorId !== userId) {
      // Same scoping as the team snapshot: admins see anyone, everyone else
      // sees the people they share a team with.
      if (!callerIsOrgStaff()) {
        const visible = await this.teams.listTeammateIds(actorId);
        if (!visible.has(userId)) {
          throw new ForbiddenException('You can only view people you share a team with');
        }
      }
    }
    const snap = await this.ensureSnapshot(userId);
    // Same read-time status recompute as the team snapshot (see above), plus the
    // server-derived leverageRatio so the drill-down's Signals panel shows it too.
    const live = freshLive(snap.live);
    const refreshed = withLeverageRatio({
      ...snap,
      live,
      status: statusFromLastActivity(snap.lastActivity, live),
    });
    // Refresh the name and avatar from the User record too, so a direct member
    // fetch — and the stories/reports built on it — matches the team-snapshot
    // cards instead of the name the snapshot froze at creation.
    try {
      const user = await this.users.findById(userId);
      refreshed.name = user.name ?? user.email;
      refreshed.email = user.email;
      refreshed.avatarDataUrl = user.avatarDataUrl;
    } catch {
      /* user deleted — keep whatever the snapshot had */
    }
    // File sets are digest evidence, never a client payload — see the team
    // read above for the reasoning.
    refreshed.sessions = refreshed.sessions.map((sess) =>
      sess.files ? { ...sess, files: undefined } : sess,
    );
    // The caller is past the visibility check above, so signing here is what
    // makes the report and story able to render their screenshots.
    await this.signShots(refreshed.sessions);
    if (refreshed.lastShot?.key) {
      const url = await this.shots.presign(refreshed.lastShot.key);
      if (url) refreshed.lastShot = { ...refreshed.lastShot, url };
    }
    return refreshed;
  }

  /**
   * GET /my/project-sync — the caller's own project→org routing for the org they
   * are signed into, plus the projects the server has actually seen so the web
   * can enumerate them. The desktop scans the member's disk; the web cannot, so
   * the list comes from the stored snapshot's sessions.
   *
   * Two things this has to get right:
   *   - A project set to `'off'` never reaches the server, so it is absent from
   *     the snapshot — but its rule still lives in the map. Every keyed project
   *     is therefore unioned in (sessions: 0) so the member can still undo an
   *     `'off'` from the web instead of being stuck with it.
   *   - `multiOrg` decides the labels the web offers: a single-org member gets
   *     "syncs / don't sync", a multi-org member also gets "follow signed-in
   *     org". The web can only ever express THIS org, so it never lists another
   *     org as a pin target — that route stays the desktop's job.
   */
  async getMyProjectSync(userId: string): Promise<{
    orgId: string;
    orgName: string;
    multiOrg: boolean;
    map: Record<string, 'sync' | 'off'>;
    projects: Array<{
      name: string;
      sessions: number;
      lastTs: string | null;
      /** The canonical registry key — what a project room/doc link must use.
       *  A row may be stored under an alias; absent when no project exists. */
      canonicalKey?: string;
    }>;
  }> {
    const orgId = currentOrgId();
    const membership = await this.memberships.findByOrgAndUser(orgId, userId);
    const map: Record<string, 'sync' | 'off'> = { ...(membership?.memberProjectSync ?? {}) };

    const seen = new Map<string, { name: string; sessions: number; lastTs: string | null }>();
    const snap = await this.repo.getSnapshot(userId);
    // The history floor holds here like every other read: a stored session
    // below it must not resurface its project name before ingest prunes it.
    const sessions = snap ? this.clipToHistoryFloor(snap).sessions : [];
    for (const s of sessions) {
      const name = (s.project ?? '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const ts = s.endedAt ?? s.startedAt ?? null;
      const cur = seen.get(key);
      if (cur) {
        cur.sessions += 1;
        if (ts && (!cur.lastTs || ts > cur.lastTs)) cur.lastTs = ts;
      } else {
        seen.set(key, { name, sessions: 1, lastTs: ts });
      }
    }
    // A project routed 'off' has no synced sessions; surface it anyway so the
    // rule is reversible from here.
    for (const key of Object.keys(map)) {
      if (!seen.has(key)) seen.set(key, { name: key, sessions: 0, lastTs: null });
    }
    const registry = new ProjectRegistry(await this.repo.listProjects());
    const projects = [...seen.values()]
      .sort((a, b) => (b.lastTs ?? '').localeCompare(a.lastTs ?? ''))
      .map((p) => {
        const canonical = registry.resolve(p.name);
        return canonical ? { ...p, canonicalKey: canonical.key } : p;
      });

    const orgs = await this.orgsService.listMyOrgs(userId);
    const orgName = orgs.find((o) => o.orgId === orgId)?.name ?? '';
    return { orgId, orgName, multiOrg: orgs.length > 1, map, projects };
  }

  /**
   * PATCH /my/project-sync — set one row of the caller's own routing for the org
   * they are signed into. The membership write is owned by
   * {@link OrgsService.updateMemberProjectSync} so the tenancy guard (never
   * record a route to a different org) lives in one place; this returns the map
   * back so the web can reflect the authoritative state without a re-fetch.
   */
  async setMyProjectSync(
    userId: string,
    project: string,
    rule: 'sync' | 'off' | 'follow',
  ): Promise<{ map: Record<string, 'sync' | 'off'> }> {
    const orgId = currentOrgId();
    const updated = await this.orgsService.updateMemberProjectSync(orgId, userId, project, rule);
    return { map: updated.memberProjectSync ?? {} };
  }

  /**
   * POST /me/project-sync — the DEVICE's counterpart of the web PATCH above. The
   * Electron app has no JWT, only its signature, so a member's edit on the
   * desktop rides the signed envelope. It writes the SAME setting the web does
   * (one source of truth both clients edit), scoped to the device's own org, so
   * the two can never disagree. The tenancy guard — never a route to another org
   * — stays in {@link OrgsService.updateMemberProjectSync}. The desktop keeps
   * cross-org pins local and only ever sends 'sync'/'off'/'follow' for THIS org.
   */
  async setMyProjectSyncForDevice(
    ctx: RopeSyncContext,
    body: { project?: unknown; rule?: unknown },
  ): Promise<{ map: Record<string, 'sync' | 'off'> }> {
    const project = typeof body?.project === 'string' ? body.project : '';
    const rule =
      body?.rule === 'sync' || body?.rule === 'off' || body?.rule === 'follow'
        ? body.rule
        : 'follow';
    const orgId = ctx.orgId;
    const memberId = ctx.device.memberId;
    const updated = await runInOrg({ orgId, userId: memberId, role: 'member' }, () =>
      this.orgsService.updateMemberProjectSync(orgId, memberId, project, rule),
    );
    return { map: updated.memberProjectSync ?? {} };
  }

  /**
   * POST /me/role — the calling DEVICE's manager status. The Electron app has
   * no JWT/login of its own, only its device signature, so this is how it
   * asks "does any team manage-view exist for me": platform admin OR a
   * manager of any team — so a role change made on the web Roles page
   * reflects in the app on its next poll, with no role logic client-side.
   * (The Team tab also shows for plain members with assigned teams — they
   * get their own card per team; see getTeamsForDevice.)
   *
   * `isAdmin` is separate from `isManager` — the web's Overview page gates
   * reporting-line WRITES (Unassigned's dropdown, Direct Reports' remove
   * button) on admin specifically, not "any manager", same as its
   * `AdminGuard`-protected PATCH /users/:id/manager. Without this, a plain
   * team manager (isManager: true, role: not admin) would see an editable
   * control that then 403s on submit instead of never being offered it.
   */
  async getMyRole(ctx: RopeSyncContext): Promise<{
    isManager: boolean;
    isAdmin: boolean;
    memberId: string;
    email: string;
    name: string;
    orgName: string;
    orgLogoDataUrl: string | null;
  }> {
    // ctx.role is the member's role in the DEVICE's org, resolved by
    // DeviceSignatureGuard from the membership row — the per-org answer, where
    // the legacy User.role would say "admin" in every org they touch.
    const isAdmin = ctx.role === 'owner' || ctx.role === 'admin';
    const isManager = isAdmin || (await this.teams.isManagerAnywhere(ctx.device.memberId));

    // Identity rides along so a device can REFRESH what it knows about itself.
    // It used to learn its email exactly once, in the enroll response, and keep
    // it forever — so a device enrolled before that field existed (or one whose
    // enroll-time lookup quietly failed) was left with an empty email for good.
    // Anything gated on "who am I" then silently misbehaved, and the desktop had
    // no way to notice or recover.
    let email = '';
    let name = '';
    try {
      const user = await this.users.findById(ctx.device.memberId);
      email = user.email;
      name = user.name ?? '';
    } catch {
      /* member removed — role still answers, identity stays blank */
    }
    // The desktop already polls this; the org's own identity rides along so the
    // top bar can brand itself without a second call.
    let orgName = '';
    let orgLogoDataUrl: string | null = null;
    try {
      const org = await this.orgs.findById(ctx.orgId);
      orgName = org?.name ?? '';
      orgLogoDataUrl = (await this.orgs.findBranding(ctx.orgId))?.logoDataUrl ?? null;
    } catch {
      /* branding is decoration — never fail the role check over it */
    }
    return {
      isManager,
      isAdmin,
      memberId: ctx.device.memberId,
      email,
      name,
      orgName,
      orgLogoDataUrl,
    };
  }

  /**
   * POST /my-orgs — every org this member can enter, for the desktop top bar's
   * org switcher. The same list the web's switcher gets from GET /me/orgs,
   * answered over the device door since the desktop discards its JWT at enroll.
   * `current` marks the org this device is bound to, so the client never has
   * to match the active org by display name.
   */
  async getMyOrgsForDevice(ctx: RopeSyncContext): Promise<{
    orgs: Array<{
      orgId: string;
      slug: string;
      name: string;
      role: OrgRole;
      current: boolean;
      logoDataUrl: string | null;
    }>;
  }> {
    const rows = await this.orgsService.listMyOrgs(ctx.device.memberId);
    return {
      orgs: rows.map((o) => ({
        orgId: o.orgId,
        slug: o.slug,
        name: o.name,
        role: o.role,
        current: o.orgId === ctx.orgId,
        logoDataUrl: o.logoDataUrl ?? null,
      })),
    };
  }

  /**
   * POST /switch-org — re-bind the calling device to another org the member
   * belongs to. The device-door sibling of AuthService.switchOrg: the same
   * membership checks, but instead of minting a token it copies the device row
   * into the target org's partition (same deviceId, same public key). From the
   * next request on, the client signs with the new orgId and
   * DeviceSignatureGuard's per-org candidate check routes it there. The source
   * org's device row deliberately stays active — that row is exactly what lets
   * a later switch back verify with no further writes. The envelope's seq is
   * consumed on success, so a captured switch envelope is answered as a
   * duplicate, never re-executed.
   */
  async switchOrgForDevice(
    ctx: RopeSyncContext,
    targetOrgId: unknown,
    seq: number,
  ): Promise<{ memberId: string; orgId: string; deviceId: string; name: string; email: string }> {
    if (typeof targetOrgId !== 'string' || !targetOrgId.trim()) {
      throw new ForbiddenException('body.orgId is required');
    }
    const orgId = targetOrgId.trim();
    const memberId = ctx.device.memberId;

    // Same scope entry and refusals as AuthService.switchOrg: "not a member"
    // and "removed" answer identically so this can't become an org-membership
    // oracle, and an unredeemed invitation is refused rather than quietly
    // activated — the redemption path owns that transition and its seat check.
    const membership = await runInOrg({ orgId, userId: memberId, role: 'member' }, () =>
      this.memberships.findByOrgAndUser(orgId, memberId),
    );
    if (!membership || membership.status === 'deactivated') {
      throw new ForbiddenException('You do not have access to that organization.');
    }
    if (membership.status !== 'active') {
      throw new ForbiddenException(
        'Your invitation to that organization has not been accepted yet.',
      );
    }

    const identity = await runInOrg({ orgId, userId: memberId, role: 'member' }, async () => {
      // A revoked row in the target org is that org's kill switch for this
      // device — the one control it has over hardware enrolled elsewhere.
      // Copying the source org's active row over it would let a revoked
      // device un-revoke itself with a single signed call. Same generic
      // refusal as a missing membership, so the response confirms nothing
      // about the revocation either.
      const existing = await this.repo.findDevice(memberId, ctx.device.deviceId);
      if (existing && existing.status === 'revoked') {
        throw new ForbiddenException('You do not have access to that organization.');
      }
      // A replayed envelope answers as a duplicate, never re-executes: the
      // bind already happened when this seq was first consumed, and re-copying
      // the source row here is exactly what would overwrite a revocation that
      // landed in between. The seq bump below is what makes this reachable.
      if (!ctx.duplicateOf) {
        await this.repo.saveDevice({ ...ctx.device, orgId });
      }
      // Same identity handoff as enroll, so the desktop can rebind atomically
      // from the response alone.
      let name = '';
      let email = '';
      try {
        const user = await this.users.findById(memberId);
        name = user.name ?? '';
        email = user.email;
      } catch {
        /* member row missing — the bind still stands */
      }
      if (!ctx.duplicateOf) {
        await this.ensureSnapshot(memberId);
        if (name) await this.refreshSnapshotName(memberId, name);
        this.logger.log(
          `Device ${ctx.device.deviceId} switched member ${memberId} from org ${ctx.orgId} to org ${orgId}`,
        );
      }
      return { memberId, orgId, deviceId: ctx.device.deviceId, name, email };
    });
    // Consume the seq in the SOURCE org — the ambient scope here, and the org
    // a replay's signature verifies against — so a captured switch envelope
    // can only ever be answered, never re-executed. Best-effort: the bind
    // already stands, so a failed bump must not fail the switch.
    try {
      await this.repo.setLastSeq(memberId, ctx.device.deviceId, seq);
    } catch (e) {
      this.logger.warn(`switch-org seq bump failed for device ${ctx.device.deviceId}: ${e}`);
    }
    return identity;
  }

  /**
   * POST /set-manager — the device-signed door to the same write the web's
   * Overview page makes via PATCH /users/:id/manager (JWT-authenticated).
   * Admin-only, same as that route (@UseGuards(AdminGuard) there; checked
   * here since a device has no role of its own to guard on). Delegates
   * straight to UsersService.setManager, so the self-assignment and
   * reporting-cycle rejections are the exact same check, not a second
   * implementation that could drift from the first.
   */
  /** The web's manager/admin writes, over the device door. Same service
   * methods and therefore the same authorization as the JWT controllers; the
   * device's enrolled role plays the part @Roles played. set-manager set the
   * precedent for admin writes on this door. */
  async adminOpForDevice(ctx: RopeSyncContext, body: Record<string, unknown>): Promise<unknown> {
    const op = typeof body.op === 'string' ? body.op : '';
    const staff = ctx.role === 'owner' || ctx.role === 'admin';
    const str = (k: string) => {
      const v = body[k];
      if (typeof v !== 'string' || !v) throw new BadRequestException(`${k} is required`);
      return v;
    };
    const actor = ctx.device.memberId;
    switch (op) {
      case 'role-set': {
        if (!staff) throw new ForbiddenException('Only an admin can change roles');
        const role = str('role');
        if (role !== 'admin' && role !== 'member')
          throw new BadRequestException('role must be admin or member');
        // The per-org MEMBERSHIP role is what authorization reads — the same
        // door the web dropdown now uses. Its guards (owner-only promotions,
        // last-owner protection, tokenVersion bump) ride along here too.
        return this.orgsService.setMemberRole(
          ctx.orgId,
          { id: actor, role: ctx.role },
          str('userId'),
          role,
        );
      }
      case 'user-remove':
        if (!staff) throw new ForbiddenException('Only an admin can remove people');
        return this.teams.removeUserFromRoster(actor, str('userId'));
      case 'team-create':
        if (!staff) throw new ForbiddenException('Only an admin can create teams');
        return this.teams.createTeam(actor, { name: str('name') });
      case 'team-rename':
        return this.teams.updateTeam(actor, str('teamId'), { name: str('name') }, ctx.role);
      case 'team-delete':
        if (!staff) throw new ForbiddenException('Only an admin can delete teams');
        return this.teams.deleteTeam(actor, str('teamId')).then(() => ({ ok: true }));
      case 'team-assign': {
        const userIds = Array.isArray(body.userIds)
          ? body.userIds.filter((x) => typeof x === 'string')
          : [];
        if (!userIds.length) throw new BadRequestException('userIds is required');
        return this.teams.addMembers(actor, str('teamId'), userIds as string[], 'member', ctx.role);
      }
      case 'team-unassign':
        return this.teams.removeMember(actor, str('teamId'), str('userId'), ctx.role);
      case 'team-role': {
        const role = str('role');
        if (role !== 'manager' && role !== 'member')
          throw new BadRequestException('role must be manager or member');
        return this.teams.setMemberRole(actor, str('teamId'), str('userId'), role, ctx.role);
      }
      case 'user-invite': {
        if (!staff) throw new ForbiddenException('Only an admin can add people');
        const name = typeof body.name === 'string' && body.name ? body.name : undefined;
        return this.users.inviteUser(str('email'), name ? { name } : {});
      }
      case 'org-invite': {
        if (!staff) throw new ForbiddenException('Only an admin can invite people');
        const emails = Array.isArray(body.emails)
          ? body.emails.filter((x): x is string => typeof x === 'string' && !!x)
          : [];
        if (!emails.length) throw new BadRequestException('emails is required');
        const role = body.role === 'admin' || body.role === 'owner' ? body.role : 'member';
        const teamId = typeof body.teamId === 'string' && body.teamId ? body.teamId : undefined;
        let email = '';
        try {
          email = (await this.users.findById(actor)).email;
        } catch {
          /* the device outlived its user row; createInvites only needs id/org/role */
        }
        return this.invites.createInvites(
          { id: actor, email, orgId: ctx.orgId, role: ctx.role as OrgRole },
          { emails, role, ...(teamId ? { teamId } : {}) },
        );
      }
      case 'user-hide-set': {
        if (!staff) throw new ForbiddenException('Only an admin can change this');
        return this.users.setHiddenFromPeers(str('userId'), body.hidden === true);
      }
      case 'roster-template':
        return { csv: buildRosterTemplateCsv() };
      case 'roster-import': {
        if (!staff) throw new ForbiddenException('Only an admin can import a roster');
        const csv = str('csv');
        if (csv.length > MAX_IMPORT_CHARS)
          throw new BadRequestException('CSV too large (max 1 MB)');
        const parsed = parseRosterCsv(csv);
        if (!parsed.rows.length) {
          throw new BadRequestException(
            parsed.errors[0]?.reason ?? 'No rows we could read in that file',
          );
        }
        const result = await this.users.importRoster(actor, parsed.rows);
        result.errors = [...parsed.errors, ...result.errors];
        return result;
      }
      default:
        throw new BadRequestException('Unknown operation');
    }
  }

  async setManagerForDevice(
    ctx: RopeSyncContext,
    body: Record<string, unknown>,
  ): Promise<{ id: string; name: string; managerId: string | null }> {
    if (!callerIsOrgStaff()) {
      throw new ForbiddenException('Only an admin can set a member’s manager');
    }
    const targetUserId = body.targetUserId;
    if (typeof targetUserId !== 'string' || !targetUserId) {
      throw new BadRequestException('targetUserId is required');
    }
    const managerId = body.managerId;
    if (managerId !== null && typeof managerId !== 'string') {
      throw new BadRequestException('managerId must be a string or null');
    }
    const updated = await this.users.setManager(targetUserId, managerId);
    return {
      id: updated.id,
      name: updated.name ?? updated.email,
      managerId: updated.managerId ?? null,
    };
  }

  /**
   * POST /team-snapshot — the same read `getTeamSnapshot` gives a JWT session,
   * reached instead via the calling device's own signature. Delegates straight
   * to `getTeamSnapshot`, which scopes by the caller's roles (admin → all,
   * manager → managed teams + self, member → self) — one implementation,
   * two doors.
   */
  async getTeamSnapshotForDevice(ctx: RopeSyncContext): Promise<TeamSnapshot> {
    return this.getTeamSnapshot(ctx.device.memberId, ctx.role);
  }

  /**
   * POST /my-teams — the teams the calling device's member can SWITCH BETWEEN
   * on the Team tab, each stamped with the caller's role IN that team:
   *   admin  → every team (panel-wide role, membership irrelevant), myRole 'admin'
   *   others → every ASSIGNED team; myRole 'manager' or 'member' per team.
   * Selecting a team they merely belong to shows only their own card — the
   * snapshot scoping (see getTeamSnapshot) makes that automatic.
   */
  /** POST /members-list — the roster with roles, for the desktop People view.
   * Read-only by design: the device door authorizes reads off the enrolled
   * membership's role; role WRITES stay behind the web's org-token door. */
  async getMembersListForDevice(ctx: RopeSyncContext): Promise<{
    members: {
      id: string;
      name: string;
      email: string;
      role: string;
      status: string;
      teams: string[];
      managerId: string | null;
      hideFromPeers: boolean;
      avatarUrl: string | null;
    }[];
  }> {
    const staff = ctx.role === 'owner' || ctx.role === 'admin';
    // A plain member sees their teammates; a manager sees the teams they run.
    const scope = staff ? null : await this.teams.listTeammateIds(ctx.device.memberId);
    const rows = await runInOrg(
      { orgId: ctx.orgId, userId: ctx.device.memberId, role: 'member' },
      () => this.users.listOrgMemberships(ctx.orgId),
    );
    const teams = await this.teams.listForActor(ctx.device.memberId, ctx.role);
    const teamsOf = new Map<string, string[]>();
    for (const t of teams) {
      for (const m of t.members) {
        teamsOf.set(m.userId, [...(teamsOf.get(m.userId) ?? []), t.name]);
      }
    }
    const visible = staff ? rows : rows.filter((r: { userId: string }) => scope!.has(r.userId));
    const members: {
      id: string;
      name: string;
      email: string;
      role: string;
      status: string;
      teams: string[];
      managerId: string | null;
      hideFromPeers: boolean;
      avatarUrl: string | null;
    }[] = [];
    for (const r of visible) {
      let name = r.email;
      let managerId: string | null = null;
      let hideFromPeers = false;
      let avatarUrl: string | null = null;
      try {
        const user = await this.users.findById(r.userId);
        // Removed from the roster (status reset to pending) — the web's /users
        // list already excludes them; without this the desktop kept them.
        if (user.status === 'pending') continue;
        name = user.name || r.email;
        managerId = user.managerId ?? null;
        hideFromPeers = user.hideFromPeers === true;
        avatarUrl = user.avatarDataUrl ?? null;
      } catch {
        /* user row raced away */
      }
      members.push({
        id: r.userId,
        name,
        email: r.email,
        role: r.role,
        status: r.status,
        teams: teamsOf.get(r.userId) ?? [],
        managerId,
        hideFromPeers,
        avatarUrl,
      });
    }
    return { members };
  }

  /**
   * The org's ASSIGNABLE roster (active + invited) for the desktop's collaborator
   * INVITE picker — the device twin of the web's GET /users (listAssignable).
   *
   * Deliberately NOT getMembersListForDevice: that door is teammate-scoped for a
   * non-staff caller, which is correct for the People/Teams views but wrong here.
   * A project FOUNDER who is a plain member must be able to invite ANY org member,
   * exactly as the web lets them — GET /users carries no @Roles. Reusing
   * listAssignable keeps ONE authorization rule (any member may read the
   * assignable roster; the invite WRITE stays gated founder/staff by invite()).
   */
  async getAssignableMembersForDevice(ctx: RopeSyncContext): Promise<{
    members: { id: string; name: string; email: string; role: string; status: string }[];
  }> {
    const users = await runInOrg(
      { orgId: ctx.orgId, userId: ctx.device.memberId, role: 'member' },
      () => this.users.listAssignable(),
    );
    return {
      members: users.map((u) => ({
        id: u.id,
        name: u.name || u.email,
        email: u.email,
        role: u.role,
        status: u.status,
      })),
    };
  }

  async getTeamsForDevice(ctx: RopeSyncContext): Promise<{
    teams: {
      id: string;
      name: string;
      memberIds: string[];
      members: { userId: string; role: 'manager' | 'member' }[];
      myRole: 'admin' | 'manager' | 'member';
    }[];
  }> {
    const memberId = ctx.device.memberId;
    const teams = await this.teams.listForActor(memberId); // admin: all; else: assigned
    const staff = ctx.role === 'owner' || ctx.role === 'admin';
    return {
      teams: teams.map((t) => ({
        id: t.id,
        name: t.name,
        memberIds: t.members.map((m) => m.userId),
        members: t.members.map((m) => ({ userId: m.userId, role: m.role })),
        myRole: staff
          ? ('admin' as const)
          : ((t.members.find((m) => m.userId === memberId)?.role ?? 'member') as
              'manager' | 'member'),
      })),
    };
  }

  /** GET /digest/me — Tier-2 auditability stub; real digest generation is a later phase. */
  async getMyDigest(_actorId: string): Promise<{ date: string; text: string | null }> {
    return { date: new Date().toISOString().slice(0, 10), text: null };
  }

  // ── omniagent tool webhooks (explicit flow → this server) ───────────────
  //
  // The Napster platform POSTs here mid-conversation when Edo invokes a tool.
  // The exact wire shape isn't pinned down in the docs, so argument extraction
  // is deliberately lenient: arguments may arrive at the top level, under
  // `arguments`/`parameters`/`data.arguments`, and possibly JSON-encoded.

  private toolArgs(body: Record<string, unknown>): Record<string, unknown> {
    const candidates = [
      (body as { arguments?: unknown }).arguments,
      (body as { parameters?: unknown }).parameters,
      (body.data as Record<string, unknown> | undefined)?.arguments,
      body,
    ];
    for (const c of candidates) {
      if (typeof c === 'string') {
        try {
          const parsed = JSON.parse(c) as unknown;
          if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
        } catch {
          /* not JSON — keep looking */
        }
      }
      if (c && typeof c === 'object') return c as Record<string, unknown>;
    }
    return {};
  }

  /**
   * Tool: get_member_context — the live brief Edo pulls at the start of a
   * check-in call. Fresh from the snapshot (DB), so it never goes stale the
   * way instructions or knowledge files can.
   */
  /**
   * Resolve WHO a tool call is about — from the server-minted session, never
   * from the model's arguments alone.
   *
   * The webhook's only transport-level credential is the shared static tool
   * key, and Napster's explicit-flow HTTP calls carry no session/connection id
   * of their own — so without this step, "whose data?" is answered by a string
   * a language model was asked nicely to copy. The session minted in
   * createCallSession (under the member's own device signature) is the
   * authority; a memberId in the arguments is only ever cross-checked against
   * it. Preference order:
   *   1. `sessionRef` argument — exact, survives two members on calls at once.
   *   2. An open session for the named memberId — for agents whose tool
   *      definition predates the ref. Turns "any member, any time" into
   *      "a member who is on a call right now".
   * No session either way ⇒ refuse.
   */
  private resolveToolSession(
    args: Record<string, unknown>,
  ): { session: ToolSession } | { error: string } {
    const ref = String(args.sessionRef ?? '').trim();
    const claimed = String(args.memberId ?? '').trim();
    // Say what ARRIVED, every time, at error level. When a real check-in failed
    // to save we could not tell which branch fired: the warn had already rolled
    // out of a ~6-minute log window, and the member had been told their
    // check-in was lost. Keys and presence only — never the values, which are
    // identifiers. `open` is the tell for a restart: sessions are in-memory, so
    // a deploy mid-call empties the store and every ref stops resolving.
    const shape =
      `keys=[${Object.keys(args).join(',')}] ref=${ref ? 'yes' : 'NO'} ` +
      `memberId=${claimed ? 'yes' : 'NO'} openSessions=${this.toolSessions.size()}`;
    if (ref) {
      const session = this.toolSessions.findByRef(ref);
      // A ref that does not resolve is NOT the end of the road. The agent keeps
      // cross-session memory (externalClientId), so it can echo a sessionRef
      // from an EARLIER call — and a restart drops every ref anyway. Measured
      // in production: `ref=yes memberId=yes openSessions=1` — a live session
      // existed, the member was named correctly, and the check-in was still
      // refused because the ref was stale. Fall through to the memberId path,
      // which is no weaker: it was already the accepted route when no ref is
      // sent, and the store — not the caller — decides what is open for whom.
      if (!session) {
        this.logger.warn(`Tool call: sessionRef did not resolve, trying memberId — ${shape}`);
      } else if (claimed && claimed !== session.memberId) {
        this.logger.error(
          `Tool call named memberId ${claimed} but the session belongs to ${session.memberId} — refused`,
        );
        return { error: UNIDENTIFIED_CALL };
      } else {
        return { session };
      }
    }
    if (!claimed) {
      this.logger.error(`Tool call carried no identifier at all — ${shape}`);
      return { error: UNIDENTIFIED_CALL };
    }
    const session = this.toolSessions.findOpenForMember(claimed);
    if (!session) {
      this.logger.error(`Tool call for ${claimed}: no open session — ${shape}`);
      return { error: UNIDENTIFIED_CALL };
    }
    return { session };
  }

  async toolMemberContext(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const args = this.toolArgs(body);
    const resolved = this.resolveToolSession(args);
    if ('error' in resolved) return { error: resolved.error };
    const { memberId, orgId } = resolved.session;
    // The tool routes are @Public + tool-key, so no ambient org scope exists —
    // establish it from the session, which recorded the tenant at call start.
    return runInOrg({ orgId, userId: memberId, role: 'member' }, () =>
      this.toolMemberContextScoped(memberId),
    );
  }

  private async toolMemberContextScoped(memberId: string): Promise<Record<string, unknown>> {
    let name: string;
    try {
      const user = await this.users.findById(memberId);
      name = user.name ?? user.email;
    } catch {
      return { error: `Unknown member "${memberId}"` };
    }

    const snap = await this.ensureSnapshot(memberId);
    const recentCheckins = snap.checkins.slice(0, 10);
    const openBlockers = recentCheckins.filter((c) => c.type === 'blocker').map((c) => c.text);
    const lastCalls = (snap.checkinCalls ?? []).slice(0, 3).map((c) => ({
      ts: c.ts,
      summary: c.summary,
    }));

    return {
      memberId,
      name,
      status: snap.status,
      lastActivity: snap.lastActivity,
      workingOnNow: snap.live?.text ? { project: snap.live.project, text: snap.live.text } : null,
      today: {
        costUsd: Number(snap.windows.today.cost.toFixed(2)),
        prompts: snap.windows.today.prompts,
      },
      recentProjects: [...new Set(snap.sessions.slice(0, 8).map((s) => s.project))].filter(Boolean),
      recentCheckins,
      openBlockers,
      recentCallSummaries: lastCalls,
    };
  }

  /**
   * Tool: save_checkin — Edo writes the structured check-in directly at the
   * end of the call, replacing the fragile spoken-recap parsing on the client.
   * Same merge semantics as the `checkins` sync payload.
   */
  async toolSaveCheckin(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const args = this.toolArgs(body);
    const resolved = this.resolveToolSession(args);
    if ('error' in resolved) return { error: resolved.error };
    const { memberId, orgId } = resolved.session;
    // Same reasoning as toolMemberContext: the route carries no ambient scope,
    // and this one WRITES — an unscoped write would throw under Postgres.
    return runInOrg({ orgId, userId: memberId, role: 'member' }, () =>
      this.toolSaveCheckinScoped(memberId, args),
    );
  }

  private async toolSaveCheckinScoped(
    memberId: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      await this.users.findById(memberId);
    } catch {
      return { error: `Unknown member "${memberId}"` };
    }

    const text = (v: unknown) =>
      String(v ?? '')
        .trim()
        .slice(0, 4000);
    const emptyish = (s: string) => !s || /^(none|nothing|n\/a|no)\b/i.test(s);
    const ts = new Date().toISOString();
    const entries: Checkin[] = [];
    const done = text(args.done);
    const today = text(args.today);
    const blockers = text(args.blockers);
    const wins = text(args.wins);
    if (!emptyish(done)) entries.push({ ts, type: 'note', text: `Done: ${done}` });
    if (!emptyish(today)) entries.push({ ts, type: 'doing', text: today });
    if (!emptyish(blockers)) entries.push({ ts, type: 'blocker', text: blockers });
    if (!emptyish(wins)) entries.push({ ts, type: 'win', text: wins });
    if (entries.length === 0) return { saved: 0, note: 'Nothing to save — all fields empty.' };

    const snap = await this.ensureSnapshot(memberId);
    // Same merge (exact + near-duplicate dedupe) as the `checkins` sync path —
    // this call and the client's recap-parsing fallback can both fire for the
    // SAME conversation (see mergeCheckins' doc comment).
    const merged = mergeCheckins(snap.checkins, entries);
    await this.repo.saveSnapshot({ ...snap, checkins: merged, lastActivity: ts });
    this.logger.log(`Tool save_checkin wrote ${entries.length} entries for ${memberId}`);
    // A spoken blocker relays to the member's project room, same as a synced
    // one — the check-in call is where blockers actually get said out loud.
    this.emitRecentBlockers(currentOrgId(), memberId, { ...snap, checkins: merged });
    return { saved: entries.length, entries };
  }

  /**
   * POST /my-checkins — the calling device's own recent check-ins. Lets the
   * desktop confirm the save_checkin tool actually landed after a call (and
   * adopt the server-written entries) before falling back to recap parsing.
   */
  async getMyCheckins(ctx: RopeSyncContext): Promise<{ checkins: Checkin[] }> {
    const snap = await this.ensureSnapshot(ctx.device.memberId);
    return { checkins: snap.checkins };
  }

  /**
   * POST /companion-config — the shared Napster companion settings (API key,
   * companion/avatar id, voice) the desktop app needs to run the check-in call,
   * served centrally so team members never paste keys of their own. Any enrolled
   * device may read it (the signature already proves it's a bound device). The
   * values come from backend env, so an admin rotates the key in one place.
   */
  async getCompanionConfig(ctx: RopeSyncContext): Promise<{
    napster: { apiKey: string; companionId: string; voiceId: string };
    titling: { apiKey: string };
    sync: {
      historyFrom: string;
      workDetail: boolean;
      transcriptSync: boolean;
      collabMcp: boolean;
      serverAnswersMentions: boolean;
    };
    projectSync: Record<string, 'sync' | 'off'>;
  }> {
    // Same resolution the rest of the omniagent flow uses: config.ropeteam
    // (coder.json / Azure App Configuration) with ROPETEAM_* env overrides.
    const n = this.napster.env();
    const c = this.cfg.ropeteam;
    const e = process.env;
    // The sharing knobs live on the org record, not env — an org decision,
    // flipped by its own admin, landing on every machine at the next config
    // fetch. ctx.orgId comes from the server-side device record, never the
    // payload. (This retired ROPETEAM_SHARE_FULL_DETAIL.)
    const org = await this.orgs.findById(ctx.orgId);
    // The member's own routing FOR THIS ORG, so a web edit reaches the device
    // that enforces it — the desktop merges these rows and stops (or resumes)
    // syncing the named projects. Only 'sync'/'off' are ever expressed here, so
    // this can never name a route to another org (see memberProjectSync).
    const membership = await this.memberships.findByOrgAndUser(ctx.orgId, ctx.device.memberId);
    return {
      napster: { apiKey: n.apiKey, companionId: n.companionId, voiceId: n.voiceId },
      titling: { apiKey: (e.ROPETEAM_TITLING_API_KEY ?? '').trim() || c.titlingApiKey },
      // Team-wide history start date — served centrally so an admin can move
      // it without shipping a new desktop build (desktop store.cjs already
      // prefers the API-fetched value over the bundled config).
      sync: {
        historyFrom: (e.ROPETEAM_HISTORY_FROM ?? '').trim() || c.historyFrom,
        // Tier 2 implies Tier 1½ on the way out too, whatever is stored.
        workDetail: org?.workDetail === true || org?.transcriptSync === true,
        transcriptSync: org?.transcriptSync === true,
        // Collab MCP — the desktop starts no MCP server without it.
        collabMcp: org?.collabMcp === true,
        // With a server key the mention agent answers centrally — devices
        // stand down so one question never gets two answers.
        serverAnswersMentions: this.cfg.isStoryConfigured(),
      },
      projectSync: membership?.memberProjectSync ?? {},
    };
  }
}
