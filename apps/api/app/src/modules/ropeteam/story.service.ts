import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import { StoryLlmClient } from './story-llm.client.js';
import { displayNameFrom } from './display-name.js';
import type {
  Checkin,
  CheckinCall,
  DevSnapshot,
  ProgressStory,
  SessionSummary,
} from './ropeteam.types.js';

export interface StoryWindow {
  /** Inclusive start (ISO). Omitted = all time. */
  from?: string;
  /** End (ISO). Omitted = now. */
  to?: string;
  /** Human label for display + cache dimension (e.g. "This Week"). */
  label?: string;
}

export interface GenerateStoryOptions {
  /** Bypass the cached story for this (member, window) and regenerate. */
  refresh?: boolean;
}

/**
 * Result of `prepareForPush` — the verdict the member's desktop acts on.
 * A discriminated union rather than thrown errors, so the desktop's proactive
 * loop treats "nothing to do" (up_to_date / insufficient) as a quiet skip.
 */
export type StoryPreparation =
  | {
      status: 'ok';
      /** The exact prompt to run on the member's own Claude Code CLI. */
      prompt: string;
      /** The model the server-side path would have used — pin it for parity. */
      model: string;
      /** Resolved window bounds to echo back on push (keeps the cache key stable). */
      from: string;
      to: string;
      windowLabel?: string;
      evidence: { sessions: number; checkins: number; checkinCalls: number };
    }
  | { status: 'up_to_date'; story: ProgressStory }
  | { status: 'insufficient' };

const EPOCH = '1970-01-01T00:00:00.000Z';

/**
 * A member's OWN story may be grounded by a few excerpts from their OWN stored
 * conversations. Session count and character budgets — the excerpt door caps
 * the same numbers again, so these only decide how much a story asks for.
 */
const STORY_EXCERPT_SESSIONS = 4;
const STORY_EXCERPT_PER_SESSION = 1000;
const STORY_EXCERPT_TOTAL = 4000;

/** Significance ≈ token volume + sub-task count — spend must not choose what the model is shown. */
const storySignificance = (s: SessionSummary): number =>
  (s.tokens?.total || 0) / 1000 + (s.subTasks?.length ?? 0) * 0.25;

/** Story window membership — undated items stay only over the open-ended all-time range. */
function storyInWindow(from: string, to: string): (iso?: string) => boolean {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  const bounded = from !== EPOCH;
  return (iso?: string): boolean => {
    if (!iso) return !bounded;
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return !bounded;
    return t >= fromMs && t <= toMs;
  };
}

/** The top-N in-window non-private sessions worth an excerpt, most significant first. */
function storyExcerptSessionIds(
  snap: DevSnapshot,
  from: string,
  to: string,
  limit: number,
): string[] {
  const inWindow = storyInWindow(from, to);
  return (snap.sessions ?? [])
    .filter((s) => !s.private && inWindow(s.endedAt || s.startedAt))
    .sort((a, b) => storySignificance(b) - storySignificance(a))
    .slice(0, limit)
    .map((s) => s.sessionId);
}

/**
 * A model that decides it cannot write the story explains itself — to us, not
 * to a manager. That text was being stored and rendered verbatim: "I can't
 * write this story from the inputs provided… if you can supply the sessions,
 * I'll produce the progress story." Same rule as upstream error text: nothing
 * addressed to the operator ever reaches someone reading about a colleague.
 *
 * Narrow on purpose — it matches the model TALKING ABOUT the task, not a story
 * that happens to mention a difficulty.
 */
const REFUSAL_RE =
  /\b(i (?:can(?:'|’)?t|cannot|am unable to|won(?:'|’)?t) (?:write|produce|generate|create)|without inventing|the instructions (?:prohibit|forbid)|if you can (?:supply|provide)|no in-period activity to report|i(?:'|’)ll produce the)/i;

export const looksLikeRefusal = (text: string): boolean => REFUSAL_RE.test(text || '');

/**
 * Whether the member has any activity after the given timestamp — i.e. the
 * cached story predates newer work and should be regenerated. Uses the
 * snapshot's `lastActivity`; false (serve cache) when either side is unknown.
 */
function hasActivitySince(storyCreatedAt: string, snap: DevSnapshot): boolean {
  const last = snap.lastActivity ? Date.parse(snap.lastActivity) : NaN;
  const made = Date.parse(storyCreatedAt);
  if (Number.isNaN(last) || Number.isNaN(made)) return false;
  return last > made;
}

/**
 * A story younger than this is served as-is even if newer work exists — an
 * actively-worked member bumps lastActivity every heartbeat, so regenerating a
 * minutes-old arc on every tick burns the member's own CLI (or the server key)
 * for no real change. Mirrors the digest's MIN_DIGEST_AGE_MS.
 */
const MIN_STORY_AGE_MS = 15 * 60_000;

/** Newer work than the story, and the story is old enough to be worth redoing. */
function storyIsStale(storyCreatedAt: string, snap: DevSnapshot): boolean {
  if (!hasActivitySince(storyCreatedAt, snap)) return false;
  const made = Date.parse(storyCreatedAt);
  return Number.isNaN(made) || Date.now() - made >= MIN_STORY_AGE_MS;
}

/**
 * Momentum for the window: this period's activity vs the immediately preceding
 * equal-length period, from the daily activity trail (token volume — the only
 * field always present). Returns a short human phrase, or null when there's no
 * meaningful prior span (open-ended "all available" windows) or no trail.
 */
function computeMomentum(snap: DevSnapshot, fromMs: number, toMs: number): string | null {
  const trail = (snap.dailyTrail?.length ? snap.dailyTrail : snap.trail) ?? [];
  if (!trail.length || !Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  const len = toMs - fromMs;
  if (!(len > 0) || fromMs <= 0) return null; // no comparable prior period
  const sumTok = (a: number, b: number): number =>
    trail.reduce((sum, p) => {
      const t = Date.parse(p.t);
      return !Number.isNaN(t) && t >= a && t < b ? sum + (p.tok || 0) : sum;
    }, 0);
  const cur = sumTok(fromMs, toMs);
  const prev = sumTok(fromMs - len, fromMs);
  if (cur === 0 && prev === 0) return null;
  if (prev === 0) return 'ramping up — little or no activity in the prior comparable period';
  const ratio = cur / prev;
  if (ratio >= 1.25)
    return `busier than the prior comparable period (~${Math.round((ratio - 1) * 100)}% more activity)`;
  if (ratio <= 0.75)
    return `quieter than the prior comparable period (~${Math.round((1 - ratio) * 100)}% less activity)`;
  return 'about the same activity as the prior comparable period';
}

/**
 * True for a single-token title that reads as a random string / raw id (e.g.
 * "asdhtvj", a hash) rather than a real name for the work. Multi-word titles
 * and short tokens are assumed meaningful.
 */
function looksLikeGibberish(title: string): boolean {
  const t = title.trim();
  if (!t || /\s/.test(t)) return false; // multi-word → assume meaningful
  const letters = t.replace(/[^a-zA-Z]/g, '');
  if (letters.length < 6) return false; // short tokens: leave them alone
  const vowels = (letters.match(/[aeiou]/gi) ?? []).length;
  return vowels / letters.length < 0.2; // very low vowel ratio → random string
}

/**
 * Generates the Individual Progress Story for one member over a time window.
 * Authorization + evidence both come from RopeteamService.getMemberSnapshot
 * (admin / team-manager / self gate); the AI key stays server-side in
 * StoryLlmClient; the result is cached per (member, window) so re-views and the
 * web + desktop surfaces reuse the same narrative instead of re-billing.
 */
@Injectable()
export class StoryService {
  constructor(
    private readonly ropeteam: RopeteamService,
    private readonly repo: RopeteamRepository,
    private readonly llm: StoryLlmClient,
  ) {}

  async generate(
    actorId: string,
    memberId: string,
    window: StoryWindow,
    opts: GenerateStoryOptions = {},
  ): Promise<ProgressStory> {
    // Authorizes (throws ForbiddenException outside scope) AND returns the
    // full per-member evidence in one call.
    const snap = await this.ropeteam.getMemberSnapshot(actorId, memberId);

    const from = window.from || EPOCH;
    const to = window.to || new Date().toISOString();

    const cached = await this.repo.getStory(memberId, from);
    // Smart staleness: serve the cached story unless the member has done work
    // since it was generated. This auto-refreshes on new activity (no manual
    // "Regenerate", even for the fixed-start "All available" / "This Week"
    // windows) while keeping repeat opens free when nothing has changed.
    if (!opts.refresh && cached && !storyIsStale(cached.createdAt, snap)) return cached;

    // Keyless mode (no storyApiKey): stories are generated on each member's own
    // Claude and pushed (see prepareForPush / savePushed); the server no longer
    // generates them. Serve the last member-pushed story — even if stale — and
    // NEVER 503 on a missing key. This is what lets the shared key be removed
    // cleanly: the web /story and legacy /story-for-device paths degrade to a
    // cached read instead of failing. Server-side generation below runs ONLY
    // while a key is still configured (the rollout fallback).
    if (!this.llm.isConfigured()) {
      if (cached) return cached;
      throw new UnprocessableEntityException(
        'No story generated yet for this timeframe — it appears once the member’s own app has produced one.',
      );
    }

    const name = displayNameFrom(snap.name, snap.email) || 'This contributor';
    // Own story only — a peer-triggered generate (storyForDevice) hands over an
    // empty map, so no colleague's turns ever enter this evidence. The excerpt
    // door refuses them regardless of this gate.
    const excerpts =
      actorId === memberId
        ? await this.ropeteam.getOwnTranscriptExcerpts(
            memberId,
            storyExcerptSessionIds(snap, from, to, STORY_EXCERPT_SESSIONS),
            { perSession: STORY_EXCERPT_PER_SESSION, total: STORY_EXCERPT_TOTAL },
          )
        : new Map<string, string>();
    const { text, counts } = this.buildEvidence(snap, name, from, to, excerpts);
    if (counts.sessions === 0 && counts.checkins === 0 && counts.checkinCalls === 0) {
      throw new UnprocessableEntityException(
        'Not enough activity in this timeframe to generate a summary.',
      );
    }

    // Human window so the model anchors the summary to the selected period.
    const range = from === EPOCH ? 'all time' : `${from.slice(0, 10)} to ${to.slice(0, 10)}`;
    const narrative = await this.llm.generate({
      personName: name,
      timeframe: `${window.label || 'the selected period'} (${range})`,
      evidence: text,
    });

    if (looksLikeRefusal(narrative)) {
      // Rejected rather than stored. Callers treat a failed story as "nothing
      // yet" and retry on the next tick, which is the honest state — better
      // than a manager reading the model's note to us.
      throw new UnprocessableEntityException(
        'The generated story was a refusal rather than a summary; discarded.',
      );
    }

    const story: ProgressStory = {
      id: `${memberId}:${from}`,
      memberId,
      generatedByUserId: actorId,
      windowFrom: from,
      windowTo: to,
      windowLabel: window.label,
      narrative,
      model: this.llm.model,
      evidence: counts,
      createdAt: new Date().toISOString(),
    };
    return this.repo.saveStory(story);
  }

  /**
   * The sweep's entry (see story-sweep.service.ts): regenerate a member's story
   * server-side when their own device is away, the member acting as themself —
   * the sweep holds no reader's scope. No-ops without a key; a window with too
   * little activity (or a refusal) throws inside generate() and is a quiet skip,
   * not a failure, exactly as it is on a read.
   */
  async refreshStoryForSweep(memberId: string, window: StoryWindow): Promise<boolean> {
    if (!this.llm.isConfigured()) return false;
    try {
      await this.generate(memberId, memberId, window, { refresh: true });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Prepare a story for DESKTOP generation: authorize + assemble the evidence,
   * then hand back the EXACT prompt the member's own Claude Code CLI should run
   * (same `buildPrompt` the server-side path uses, so the narrative's format is
   * identical — only the model/credential differs).
   *
   * The proactive "only regenerate on new activity" gate lives here, server-side
   * — the single source of truth — so the desktop just acts on the verdict:
   *  - `up_to_date`   → the cached story still reflects the latest work; skip.
   *  - `insufficient` → not enough activity in the window; skip (no story).
   *  - `ok`           → run `prompt` on the member's CLI, then POST it back.
   */
  async prepareForPush(
    actorId: string,
    memberId: string,
    window: StoryWindow,
  ): Promise<StoryPreparation> {
    const snap = await this.ropeteam.getMemberSnapshot(actorId, memberId);
    const from = window.from || EPOCH;
    const to = window.to || new Date().toISOString();

    const cached = await this.repo.getStory(memberId, from);
    if (cached && !storyIsStale(cached.createdAt, snap)) {
      return { status: 'up_to_date', story: cached };
    }

    const name = displayNameFrom(snap.name, snap.email) || 'This contributor';
    // Own story only, delivered to the member's own machine — see generate().
    const excerpts =
      actorId === memberId
        ? await this.ropeteam.getOwnTranscriptExcerpts(
            memberId,
            storyExcerptSessionIds(snap, from, to, STORY_EXCERPT_SESSIONS),
            { perSession: STORY_EXCERPT_PER_SESSION, total: STORY_EXCERPT_TOTAL },
          )
        : new Map<string, string>();
    const { text, counts } = this.buildEvidence(snap, name, from, to, excerpts);
    if (counts.sessions === 0 && counts.checkins === 0 && counts.checkinCalls === 0) {
      return { status: 'insufficient' };
    }

    const range = from === EPOCH ? 'all time' : `${from.slice(0, 10)} to ${to.slice(0, 10)}`;
    const prompt = this.llm.buildPrompt({
      personName: name,
      timeframe: `${window.label || 'the selected period'} (${range})`,
      evidence: text,
    });

    return {
      status: 'ok',
      prompt,
      model: this.llm.model,
      from,
      to,
      windowLabel: window.label,
      evidence: counts,
    };
  }

  /**
   * Persist a narrative the member's device generated on its own Claude (see
   * `prepareForPush`). Authorization reuses the same `getMemberSnapshot` gate;
   * callers pass their own id as both actor and member (a device may only push
   * its own member's story). The cache key (`memberId:windowFrom`) is identical
   * to the server-side path, so desktop- and server-generated stories share one
   * slot and one read path.
   */
  async savePushed(
    actorId: string,
    memberId: string,
    window: StoryWindow,
    narrative: string,
    counts?: Partial<{ sessions: number; checkins: number; checkinCalls: number }>,
    model?: string,
  ): Promise<ProgressStory> {
    await this.ropeteam.getMemberSnapshot(actorId, memberId);

    const clean = (narrative || '').trim().slice(0, 6000);
    if (!clean) {
      throw new UnprocessableEntityException('Pushed story narrative is empty.');
    }

    const from = window.from || EPOCH;
    const to = window.to || new Date().toISOString();
    const n = (v: unknown): number =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;

    if (looksLikeRefusal(narrative)) {
      // Rejected rather than stored. Callers treat a failed story as "nothing
      // yet" and retry on the next tick, which is the honest state — better
      // than a manager reading the model's note to us.
      throw new UnprocessableEntityException(
        'The generated story was a refusal rather than a summary; discarded.',
      );
    }

    const story: ProgressStory = {
      id: `${memberId}:${from}`,
      memberId,
      generatedByUserId: actorId,
      windowFrom: from,
      windowTo: to,
      windowLabel: window.label,
      narrative: clean,
      // Provenance: the member's own Claude Code CLI, not the shared server key.
      model: (model || '').trim().slice(0, 60) || `${this.llm.model} (member device)`,
      evidence: counts
        ? {
            sessions: n(counts.sessions),
            checkins: n(counts.checkins),
            checkinCalls: n(counts.checkinCalls),
          }
        : undefined,
      createdAt: new Date().toISOString(),
    };
    return this.repo.saveStory(story);
  }

  /** Return the cached story for a (member, window) without generating one. */
  async getCached(
    actorId: string,
    memberId: string,
    from: string | undefined,
  ): Promise<ProgressStory | null> {
    // Reuse the same access gate before revealing anything about the member.
    await this.ropeteam.getMemberSnapshot(actorId, memberId);
    return this.repo.getStory(memberId, from || EPOCH);
  }

  // ── evidence assembly (Tier-1 safe: titles/summaries/checkins, no prompts) ─
  private buildEvidence(
    snap: DevSnapshot,
    name: string,
    from: string,
    to: string,
    excerpts?: Map<string, string>,
  ): { text: string; counts: NonNullable<ProgressStory['evidence']> } {
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    // An undated item used to be kept regardless of window, so a member with
    // nothing in the week still cleared the "is there activity" guard — the
    // model was then handed last month's work, saw none of it fell in range,
    // and refused. That refusal was stored and shown as the story.
    // Over all time there is no range to fall outside of, so keep them there.
    const inWindow = storyInWindow(from, to);

    // All sessions in the window (the story reaches as far back as the data;
    // there is no date floor). For long ranges we can't feed every session to
    // the model — so we DETAIL the most significant ones and ROLL UP the rest,
    // rather than silently dropping the oldest. Significance ≈ spend + how much
    // work happened in the session (sub-tasks), so big older work still counts.
    const DETAIL_CAP = 30;
    const windowSessions = (snap.sessions ?? []).filter(
      (s: SessionSummary) => !s.private && inWindow(s.endedAt || s.startedAt),
    );
    // Top-N by significance across the whole window, then shown newest-first.
    const detailed = [...windowSessions]
      .sort((a, b) => storySignificance(b) - storySignificance(a))
      .slice(0, DETAIL_CAP)
      .sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
    const checkins = (snap.checkins ?? [])
      .filter((c: Checkin) => inWindow(c.ts))
      .sort((a, b) => (a.ts || '').localeCompare(b.ts || ''))
      .slice(0, 40);
    const calls = (snap.checkinCalls ?? [])
      .filter((c: CheckinCall) => inWindow(c.ts))
      .sort((a, b) => (a.ts || '').localeCompare(b.ts || ''))
      .slice(0, 10);

    const day = (iso?: string): string => (iso ? iso.slice(0, 10) : '');
    const lines: string[] = [];
    lines.push(`Member: ${name}${snap.role ? ` (${snap.role})` : ''}`);

    // Blockers first — a manager must see at a glance whether they're stuck.
    const blockers = checkins.filter((c) => c.type === 'blocker');
    if (blockers.length) {
      lines.push(
        `\nOPEN BLOCKERS (surface prominently): ` +
          blockers
            .map((c) => (c.text || '').trim().slice(0, 200))
            .filter(Boolean)
            .join(' | '),
      );
    }
    // Momentum — this period vs the prior comparable one.
    const momentum = computeMomentum(snap, fromMs, toMs);
    if (momentum) lines.push(`\nMomentum: ${momentum}.`);

    if (detailed.length) {
      const heading =
        windowSessions.length > detailed.length
          ? `\nMost significant work sessions (top ${detailed.length} of ${windowSessions.length}, newest first):`
          : '\nWork sessions (newest first):';
      lines.push(heading);
      for (const s of detailed) {
        const raw = (s.title || '').trim();
        // A native/AI title that reads as a random string or raw identifier is
        // not a real name for the work — drop it so the model describes the
        // session from its summary instead of quoting gibberish.
        const title = raw && !looksLikeGibberish(raw) ? raw : '';
        const proj = s.project ? ` [${s.project}]` : '';
        const when = day(s.startedAt);
        lines.push(`- ${title || 'Untitled session'}${proj}${when ? ` — ${when}` : ''}`);
        if (s.description) lines.push(`  summary: ${s.description.slice(0, 300)}`);
        for (const st of (s.subTasks ?? []).slice(0, 6)) {
          if (st.summary)
            lines.push(
              `  · ${st.summary.slice(0, 160)}${st.resolved === false ? ' (unresolved)' : ''}`,
            );
        }
        const excerpt = excerpts?.get(s.sessionId);
        if (excerpt) {
          lines.push('  conversation excerpt (opening and latest turns, redacted):');
          for (const l of excerpt.split('\n')) lines.push(`    ${l}`);
        }
      }
    }

    // Rollup of the WHOLE window — breadth the detailed list doesn't cover, so
    // the summary can speak to the full period, not just the top sessions.
    if (windowSessions.length > detailed.length) {
      const byProject = new Map<string, number>();
      let earliest = '';
      let latest = '';
      for (const s of windowSessions) {
        const p = s.project || 'unassigned';
        byProject.set(p, (byProject.get(p) ?? 0) + 1);
        const start = s.startedAt || '';
        const end = s.endedAt || s.startedAt || '';
        if (start && (!earliest || start < earliest)) earliest = start;
        if (end && (!latest || end > latest)) latest = end;
      }
      const projBits = [...byProject.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([p, n]) => `${p} (${n})`);
      const span = earliest ? `${day(earliest)} → ${day(latest)}` : '';
      lines.push(
        `\nFull-period rollup — ${windowSessions.length} sessions total` +
          (span ? `, spanning ${span}` : '') +
          (projBits.length ? `; by project: ${projBits.join(', ')}` : '') +
          `. Use this for overall breadth; the ${detailed.length} most significant are detailed above.`,
      );
    }

    if (checkins.length) {
      lines.push('\nCheck-ins (chronological):');
      for (const c of checkins) {
        lines.push(`- [${c.type}] ${(c.text || '').slice(0, 240)}${c.ts ? ` (${day(c.ts)})` : ''}`);
      }
    }

    if (calls.length) {
      lines.push('\nRecorded standups (recap):');
      for (const c of calls) {
        if (c.summary) lines.push(`- ${c.summary.slice(0, 300)}${c.ts ? ` (${day(c.ts)})` : ''}`);
      }
    }

    const sig = snap.signals ?? {};
    const sigBits: string[] = [];
    if (sig.climbStage) sigBits.push(`working style: ${sig.climbStage}`);
    if (typeof sig.closureRate === 'number')
      sigBits.push(`closure rate: ${Math.round(sig.closureRate * 100)}%`);
    if (sig.divergenceFlag) sigBits.push('recent divergence flagged');
    if (sigBits.length) lines.push(`\nSignals: ${sigBits.join(', ')}.`);

    return {
      text: lines.join('\n').trim(),
      counts: {
        sessions: windowSessions.length,
        checkins: checkins.length,
        checkinCalls: calls.length,
      },
    };
  }
}
