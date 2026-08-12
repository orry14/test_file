import { Injectable, Logger } from '@nestjs/common';
import { runInOrg, runUnscoped } from '../../common/context/org-context.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AppConfigService } from '../config/config.service.js';
import { clipSnapshotToFloor, historyFloorMsFrom } from './history-floor.js';
import { displayNameFrom } from './display-name.js';
import { usableZone, zonedMidnightUtc, zonedParts } from './digest-window.js';
import { normalizeProjectKey } from './project-registry.js';
import { ReportLlmClient } from './report-llm.client.js';
import { ROPETEAM_EVENTS, type RecapReadyEvent } from './ropeteam.events.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import type { SessionSummary } from './ropeteam.types.js';

/** Hourly is plenty: the recap covers yesterday, and posting is idempotent. */
const TICK_MS = 60 * 60_000;
/** Mirrors the chat side's room-derivation window (thread-access.ts) — a
 *  recap goes only where a room exists to receive it. */
const PROJECT_ACTIVE_WINDOW_MS = 7 * 24 * 3600e3;
/** Recaps per org per tick — a runaway org cannot monopolize the process. */
const MAX_PROJECTS_PER_TICK = 20;
const MAX_LINES = 6;

/**
 * The project recap agent's server half: once a day, per project room, "what
 * moved yesterday" — assembled from the same Tier-1 card facts the room's
 * Work tab shows. With a server key the prose comes from a model run over
 * those facts; keyless it is the announcer style, deterministic text from
 * computed data.
 *
 * The chat side owns the persisted once-per-day claim and the post; this
 * service never imports chat (S13) — it emits, EVERY tick for the rest of the
 * org-day, from a compose-once cache. Re-emitting is what makes a failed post
 * retryable at all: the listener releases its claim on failure, and without a
 * next event that release would be dead code and the day's recap silently
 * lost.
 */
@Injectable()
export class RecapService {
  private readonly logger = new Logger(RecapService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /** `${orgId}|${day}|${projectKey}` → composed text. Compose (and any model
   *  call) runs once; the emit repeats until the chat side has posted. */
  private readonly composed = new Map<string, string>();

  constructor(
    private readonly orgs: OrgsRepository,
    private readonly repo: RopeteamRepository,
    private readonly users: UsersService,
    private readonly teams: TeamsService,
    private readonly llm: ReportLlmClient,
    private readonly cfg: AppConfigService,
    private readonly events: EventEmitter2,
  ) {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  isEnabled(): boolean {
    return (process.env.ROPETEAM_PROJECT_RECAP ?? '').trim() !== 'false';
  }

  async tick(): Promise<number> {
    if (!this.isEnabled() || this.running) return 0;
    this.running = true;
    let emitted = 0;
    try {
      const orgs = await runUnscoped('project recap: enumerate orgs', () => this.orgs.listAll());
      for (const org of orgs) {
        try {
          emitted += await runInOrg({ orgId: org.id, userId: 'system', role: 'owner' }, () =>
            this.recapOrg(org.id, org.timezone),
          );
        } catch (err) {
          this.logger.warn(
            `Recap failed for org ${org.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      this.running = false;
    }
    return emitted;
  }

  private async recapOrg(orgId: string, timezone: string | undefined): Promise<number> {
    const zone = usableZone(timezone);
    const now = new Date();
    const today = zonedParts(now, zone);
    const dayEnd = zonedMidnightUtc(today.y, today.m, today.d, zone);
    const prev = new Date(Date.UTC(today.y, today.m - 1, today.d) - 86_400_000);
    const y = prev.getUTCFullYear();
    const m = prev.getUTCMonth() + 1;
    const d = prev.getUTCDate();
    const dayStart = zonedMidnightUtc(y, m, d, zone);
    const day = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    // Yesterday moved on — compose-once entries for older days are done.
    for (const key of this.composed.keys()) {
      if (key.startsWith(`${orgId}|`) && !key.startsWith(`${orgId}|${day}|`)) {
        this.composed.delete(key);
      }
    }

    const activeCutoff = now.getTime() - PROJECT_ACTIVE_WINDOW_MS;
    const rooms = (await this.repo.listProjects()).filter(
      (p) => p.members.filter((mm) => Date.parse(mm.lastActiveAt) >= activeCutoff).length >= 2,
    );
    if (!rooms.length) return 0;
    // Sessions may still carry a pre-rename name — every name resolves.
    const roomByName = new Map<string, (typeof rooms)[number]>();
    for (const p of rooms) {
      roomByName.set(p.key, p);
      for (const a of p.aliases ?? []) roomByName.set(a, p);
    }

    const floor = historyFloorMsFrom(
      process.env.ROPETEAM_HISTORY_FROM || this.cfg.ropeteam.historyFrom,
    );
    const hidden = await this.users.listHiddenFromPeers();
    const snapshots = (await this.repo.listAllSnapshots()).filter((s) => !hidden.has(s.id));
    const users = await this.users.findManyByIds(snapshots.map((s) => s.id));
    const startMs = dayStart.getTime();
    const endMs = dayEnd.getTime();

    type Row = { memberId: string; name: string; session: SessionSummary };
    const byProject = new Map<string, Row[]>();
    for (const snap of snapshots) {
      const clipped = clipSnapshotToFloor(snap, floor);
      const user = users.get(snap.id);
      const name = displayNameFrom(user?.name ?? snap.name, user?.email ?? snap.email) || snap.id;
      for (const s of clipped.sessions ?? []) {
        if (s.private || !s.project || !s.title) continue;
        const at = Date.parse(s.endedAt ?? s.startedAt ?? '');
        if (Number.isNaN(at) || at < startMs || at >= endMs) continue;
        const room = roomByName.get(normalizeProjectKey(s.project));
        if (!room) continue;
        const rows = byProject.get(room.key) ?? [];
        rows.push({ memberId: snap.id, name, session: s });
        byProject.set(room.key, rows);
      }
    }

    let emitted = 0;
    const eligible = rooms.filter((p) => byProject.has(p.key));
    if (eligible.length > MAX_PROJECTS_PER_TICK) {
      this.logger.warn(
        `Recap: org ${orgId} has ${eligible.length} active projects, capping at ${MAX_PROJECTS_PER_TICK} today`,
      );
    }
    // Teammate sets are read per active roster member across rooms — memoized
    // for the tick so a member on five rosters costs one read.
    const teammatesOf = new Map<string, Set<string>>();
    const canSee = async (viewerId: string, candidateId: string): Promise<boolean> => {
      if (viewerId === candidateId) return true;
      let set = teammatesOf.get(viewerId);
      if (!set) {
        set = await this.teams.listTeammateIds(viewerId);
        teammatesOf.set(viewerId, set);
      }
      return set.has(candidateId);
    };
    for (const p of eligible.slice(0, MAX_PROJECTS_PER_TICK)) {
      const cacheKey = `${orgId}|${day}|${p.key}`;
      let text = this.composed.get(cacheKey);
      if (text === undefined) {
        // A name goes in only when the room's whole active roster could open
        // that member's cards anyway — same rule as the chat listener's, held
        // here because the text is composed here.
        const audience = p.members
          .filter((mm) => Date.parse(mm.lastActiveAt) >= activeCutoff)
          .map((mm) => mm.memberId);
        const rows: Row[] = [];
        for (const row of byProject.get(p.key)!) {
          let visible = true;
          for (const viewer of audience) {
            if (!(await canSee(viewer, row.memberId))) {
              visible = false;
              break;
            }
          }
          if (visible) rows.push(row);
        }
        if (!rows.length) {
          this.composed.set(cacheKey, '');
          continue;
        }
        text = (await this.compose(p.name, day, rows)) ?? '';
        this.composed.set(cacheKey, text);
      }
      if (!text) continue;
      this.events.emit(ROPETEAM_EVENTS.RECAP_READY, {
        orgId,
        projectKey: p.key,
        day,
        text,
      } satisfies RecapReadyEvent);
      emitted += 1;
    }
    return emitted;
  }

  /**
   * The keyless shape is the contract; the model only rewrites it as prose.
   * Either way the facts are the same card fields the room already shows —
   * titles and summaries, never money, never a conversation turn. Member
   * text flattens to one line per record: a newline inside a title must not
   * mint extra records.
   */
  private async compose(
    projectName: string,
    day: string,
    rows: { name: string; session: SessionSummary }[],
  ): Promise<string | null> {
    const flat = (v: string | undefined, max: number) =>
      (v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    const people = [...new Set(rows.map((r) => r.name))];
    const lines = rows
      .slice(0, MAX_LINES)
      .map(
        (r) =>
          `• ${r.name} — ${flat(r.session.title, 120)}${r.session.committed ? ' (committed)' : ''}`,
      );
    const more = rows.length - MAX_LINES;
    const assembled = [
      `**Yesterday in ${projectName}** — ${rows.length} session${rows.length === 1 ? '' : 's'} by ${people.join(', ')}.`,
      ...lines,
      ...(more > 0 ? [`…and ${more} more`] : []),
    ].join('\n');

    if (!this.llm.isConfigured()) return assembled;
    try {
      const detail = rows
        .slice(0, 20)
        .map(
          (r) =>
            `${r.name} — ${flat(r.session.title, 120)}${r.session.committed ? ' [committed]' : ''}${r.session.description ? ` — ${flat(r.session.description, 160)}` : ''}`,
        )
        .join('\n');
      const raw = await this.llm.generateJson(
        this.llm.buildRecapPrompt({ projectName, day, lines: detail }),
        this.llm.recapMaxTokens,
      );
      const text =
        raw && typeof raw === 'object' && typeof (raw as { text?: unknown }).text === 'string'
          ? ((raw as { text: string }).text ?? '').trim().slice(0, 1500)
          : '';
      if (text) return `**Yesterday in ${projectName}** — ${text}`;
    } catch (err) {
      this.logger.warn(
        `Recap prose failed for ${projectName}, using the assembled form: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return assembled;
  }
}
