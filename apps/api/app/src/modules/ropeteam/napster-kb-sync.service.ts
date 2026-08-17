import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppConfigService } from '../config/config.service.js';
import { clipSnapshotToFloor, historyFloorMsFrom } from './history-floor.js';
import { UsersService } from '../users/users.service.js';
import { NapsterClient } from './napster-client.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import {
  KB_DOC_TYPES,
  type DevSnapshot,
  type KbDocType,
  type RopeNapsterProfile,
} from './ropeteam.types.js';

/**
 * Keeps each member's Napster knowledge collection in sync with the DB.
 *
 * The DB is the source of truth; the KB is a derived, regenerable index. Per
 * member we maintain ONE rolling file per digest type (profile / activity /
 * checkin-history): on sync, the previous file is deleted and a fresh one is
 * ingested, so the collection never accumulates stale duplicates.
 *
 * Upload transport: the platform ingests files by fetching a URL. Rather than
 * staging blobs, this service serves the markdown itself from
 * GET /api/ropeteam/kb-files/... behind a short-lived HMAC capability URL —
 * the digest is regenerated from the snapshot at fetch time, so what the
 * platform ingests is exactly current. (The API must be publicly reachable —
 * the same requirement the tool webhooks already impose.)
 *
 * Triggers: a new check-in call landing in the snapshot (debounced), first
 * provisioning, and a daily background resync for drift (activity digests go
 * stale on their own even with no calls).
 */
const DEBOUNCE_MS = 30_000;
const DAILY_MS = 24 * 60 * 60_000;
const URL_TTL_MS = 60 * 60_000; // capability URL life — ingestion fetches promptly

const MAX_CALLS_IN_HISTORY = 10;
const MAX_TURNS_PER_CALL = 30;
const MAX_TURN_CHARS = 280;

@Injectable()
export class NapsterKbSyncService {
  private readonly logger = new Logger(NapsterKbSyncService.name);
  private readonly pending = new Map<string, NodeJS.Timeout>(); // memberId → debounce timer
  private readonly running = new Set<string>();
  private dailyTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly repo: RopeteamRepository,
    private readonly users: UsersService,
    private readonly napster: NapsterClient,
    private readonly cfg: AppConfigService,
  ) {
    // Daily drift resync. unref() so the timer never holds the process open.
    this.dailyTimer = setInterval(() => void this.syncAll(), DAILY_MS);
    this.dailyTimer.unref();
  }

  private toolKey(): string {
    return (process.env.ROPETEAM_TOOL_KEY ?? '').trim() || this.cfg.ropeteam.toolKey;
  }

  private baseUrl(): string {
    const raw = (process.env.ROPETEAM_TOOL_BASE_URL ?? '').trim() || this.cfg.ropeteam.toolBaseUrl;
    return raw.replace(/\/+$/, '');
  }

  isEnabled(): boolean {
    return !!this.toolKey() && !!this.baseUrl() && this.napster.isConfigured();
  }

  // ── capability URLs ─────────────────────────────────────────────────────

  private signature(memberId: string, docType: string, exp: number): string {
    return createHmac('sha256', this.toolKey())
      .update(`${memberId}:${docType}:${exp}`)
      .digest('hex');
  }

  /** The URL the Napster platform fetches during ingestion. */
  fileUrl(memberId: string, docType: KbDocType): string {
    const exp = Date.now() + URL_TTL_MS;
    const sig = this.signature(memberId, docType, exp);
    return `${this.baseUrl()}/api/ropeteam/kb-files/${memberId}/${docType}.md?exp=${exp}&sig=${sig}`;
  }

  /** Constant-time check for the serving endpoint. */
  verifySignature(memberId: string, docType: string, exp: number, sig: string): boolean {
    if (!this.toolKey() || !Number.isFinite(exp) || exp < Date.now()) return false;
    const expected = Buffer.from(this.signature(memberId, docType, exp));
    const got = Buffer.from(String(sig));
    return got.length === expected.length && timingSafeEqual(got, expected);
  }

  // ── digest rendering (regenerated live at fetch time) ───────────────────

  async renderDoc(memberId: string, docType: KbDocType): Promise<string> {
    const user = await this.users.findById(memberId); // 404s on unknown member
    const name = user.name ?? user.email;
    // Same floor every reader applies — a member who stopped syncing before the
    // floor must not keep pre-floor titles or call transcripts alive in the KB.
    const raw = await this.repo.getSnapshot(memberId);
    const floor = historyFloorMsFrom(
      (process.env.ROPETEAM_HISTORY_FROM ?? '').trim() || this.cfg.ropeteam.historyFrom,
    );
    const snap = raw ? clipSnapshotToFloor(raw, floor) : raw;
    switch (docType) {
      case 'profile':
        return this.profileMd(name, user.role);
      case 'activity':
        return this.activityMd(name, snap);
      case 'checkin-history':
        return this.checkinHistoryMd(name, snap);
      default:
        throw new NotFoundException(`Unknown doc type "${String(docType)}"`);
    }
  }

  private profileMd(name: string, role: string): string {
    return [
      `# ${name} — team member profile`,
      '',
      `- Name: ${name}`,
      `- Role: ${role}`,
      '',
      `${name} does a short daily check-in call with Edo inside the Ropeteam desktop app: ` +
        'what they finished, what they are focused on today, blockers, and wins. The other ' +
        `documents in this collection are ${name}'s recent activity digest and check-in history.`,
    ].join('\n');
  }

  private activityMd(name: string, snap: DevSnapshot | null): string {
    const lines = [`# ${name} — current work digest`, ''];
    if (!snap) {
      lines.push('No activity has been synced yet.');
      return lines.join('\n');
    }
    lines.push(`- Status: ${snap.status}`);
    if (snap.lastActivity) lines.push(`- Last active: ${snap.lastActivity}`);
    if (snap.live?.text)
      lines.push(`- Working on right now: ${snap.live.text} (${snap.live.project})`);
    const projects = [...new Set(snap.sessions.map((s) => s.project).filter(Boolean))];
    if (projects.length) lines.push(`- Recent projects: ${projects.slice(0, 8).join(', ')}`);
    lines.push('');

    const sessions = snap.sessions.slice(0, 10);
    if (sessions.length) {
      lines.push('## Recent work sessions');
      for (const s of sessions) {
        const when = s.startedAt ? s.startedAt.slice(0, 10) : '';
        lines.push(`- ${when} · ${s.title ?? 'Session'} (${s.project ?? 'unknown project'})`);
        if (s.description) lines.push(`  ${s.description}`);
      }
      lines.push('');
    }

    const blockers = snap.checkins.filter((c) => c.type === 'blocker').slice(0, 5);
    if (blockers.length) {
      lines.push('## Open blockers (most recent first)');
      for (const b of blockers) lines.push(`- ${b.ts.slice(0, 10)} · ${b.text}`);
      lines.push('');
    }
    const wins = snap.checkins.filter((c) => c.type === 'win').slice(0, 5);
    if (wins.length) {
      lines.push('## Recent wins');
      for (const w of wins) lines.push(`- ${w.ts.slice(0, 10)} · ${w.text}`);
    }
    return lines.join('\n');
  }

  private checkinHistoryMd(name: string, snap: DevSnapshot | null): string {
    const lines = [`# ${name} — daily check-in history`, ''];
    const calls = (snap?.checkinCalls ?? []).slice(0, MAX_CALLS_IN_HISTORY);
    if (!calls.length) {
      lines.push('No recorded check-in calls yet.');
      return lines.join('\n');
    }
    for (const call of calls) {
      lines.push(`## Check-in on ${call.ts.slice(0, 10)}`);
      if (call.summary) lines.push(`Recap: ${call.summary}`, '');
      const turns = call.transcript.slice(0, MAX_TURNS_PER_CALL);
      for (const t of turns) {
        const who = t.role === 'user' ? name : 'Edo';
        lines.push(`- ${who}: ${t.text.slice(0, MAX_TURN_CHARS)}`);
      }
      if (call.transcript.length > turns.length) {
        lines.push(`- (${call.transcript.length - turns.length} more turns omitted)`);
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  private docSummary(name: string, docType: KbDocType): string {
    switch (docType) {
      case 'profile':
        return `Who ${name} is: name and role.`;
      case 'activity':
        return `${name}'s current work: active projects, recent sessions, open blockers, wins.`;
      case 'checkin-history':
        return `${name}'s recent daily check-in call recaps and transcripts.`;
    }
  }

  // ── sync ────────────────────────────────────────────────────────────────

  /** Debounced trigger — call whenever a member's data changed meaningfully. */
  scheduleMemberSync(memberId: string): void {
    if (!this.isEnabled()) return;
    const existing = this.pending.get(memberId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.pending.delete(memberId);
      void this.syncMember(memberId).catch((err) =>
        this.logger.warn(`KB sync for ${memberId} failed: ${String(err)}`),
      );
    }, DEBOUNCE_MS);
    timer.unref();
    this.pending.set(memberId, timer);
  }

  /**
   * Rolling replacement of all digest files for one member. No-op unless the
   * member has a provisioned agent+KB (nothing to sync into otherwise).
   */
  async syncMember(memberId: string): Promise<void> {
    if (!this.isEnabled() || this.running.has(memberId)) return;
    const profile = await this.repo.findNapsterProfile(memberId);
    if (!profile) return;

    this.running.add(memberId);
    try {
      const user = await this.users.findById(memberId);
      const name = user.name ?? user.email;
      const kbFiles: Record<string, string> = { ...(profile.kbFiles ?? {}) };

      for (const docType of KB_DOC_TYPES) {
        const old = kbFiles[docType];
        if (old) await this.napster.deleteKnowledgeFile(profile.knowledgeBaseId, old);
        const fileId = await this.napster.uploadKnowledgeFile(profile.knowledgeBaseId, {
          url: this.fileUrl(memberId, docType),
          summary: this.docSummary(name, docType),
        });
        kbFiles[docType] = fileId;
      }

      await this.repo.saveNapsterProfile({
        ...profile,
        kbFiles,
        updatedAt: new Date().toISOString(),
      });
      this.logger.log(`KB synced for ${memberId} (${KB_DOC_TYPES.join(', ')})`);
    } finally {
      this.running.delete(memberId);
    }
  }

  /** Daily drift pass over every provisioned member. */
  async syncAll(): Promise<void> {
    if (!this.isEnabled()) return;
    let profiles: RopeNapsterProfile[] = [];
    try {
      profiles = await this.repo.listAllNapsterProfiles();
    } catch (err) {
      this.logger.warn(`KB syncAll: listing profiles failed: ${String(err)}`);
      return;
    }
    for (const p of profiles) {
      await this.syncMember(p.memberId).catch((err) =>
        this.logger.warn(`KB syncAll for ${p.memberId} failed: ${String(err)}`),
      );
    }
  }
}
