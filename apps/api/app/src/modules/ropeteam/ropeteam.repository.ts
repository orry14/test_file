import { Injectable } from '@nestjs/common';
import { matchWeekReports } from './report-week-match.js';
import type {
  DevSnapshot,
  ProgressStory,
  RopeDevice,
  RopeEnrollToken,
  RopeEvent,
  RopeNapsterProfile,
  RopeSeqCounter,
  ManagerAdjustment,
  OneOnOnePrep,
  ProjectDoc,
  ProjectAccess,
  ProjectDocKind,
  RopeProject,
  RopeTranscriptAccess,
  RopeTranscriptChunk,
  RopeTranscriptIndex,
  TeamDigest,
  WorkReport,
} from './ropeteam.types.js';

/**
 * Default in-memory implementation of the Rope Team repository contract.
 * Production overrides this with `PostgresRopeteamRepository` (see
 * ropeteam.module.ts) — same factory pattern as UsersRepository / TasksRepository.
 */
@Injectable()
export class RopeteamRepository {
  private readonly devicesByKey = new Map<string, RopeDevice>(); // `${memberId}:${deviceId}`
  private readonly enrollTokens = new Map<string, RopeEnrollToken>(); // by token
  private readonly seqCounters = new Map<string, RopeSeqCounter>(); // `${memberId}:${deviceId}`
  private readonly events: RopeEvent[] = [];
  private readonly snapshots = new Map<string, DevSnapshot>(); // by memberId
  private readonly napsterProfiles = new Map<string, RopeNapsterProfile>(); // by memberId
  private readonly stories = new Map<string, ProgressStory>(); // `${memberId}:${windowFrom}`
  private readonly reports = new Map<string, WorkReport>(); // `${memberId}:${windowFrom}`
  private readonly digests = new Map<string, TeamDigest>(); // by windowFrom (one org per scope)
  private readonly adjustments = new Map<string, ManagerAdjustment>(); // by itemKey
  private readonly preps = new Map<string, OneOnOnePrep>(); // `${memberId}:${windowFrom}`
  private readonly projects = new Map<string, RopeProject>(); // by stable id
  private readonly projectDocs = new Map<string, ProjectDoc>(); // `${projectKey}:${kind}[:prev]`
  private readonly projectAccess = new Map<string, ProjectAccess>(); // `${projectKey}:${memberId}`
  private readonly transcriptChunks = new Map<string, RopeTranscriptChunk>(); // by id
  private readonly transcriptIndexes = new Map<string, RopeTranscriptIndex>(); // by sessionId
  private readonly transcriptAccess: RopeTranscriptAccess[] = [];

  // ── devices ───────────────────────────────────────────────────────────
  async findDevice(memberId: string, deviceId: string): Promise<RopeDevice | null> {
    return this.devicesByKey.get(`${memberId}:${deviceId}`) ?? null;
  }

  async listDevicesForMember(memberId: string): Promise<RopeDevice[]> {
    return [...this.devicesByKey.values()].filter((d) => d.memberId === memberId);
  }

  /** Every enrolled device across every member — backs the admin enrollment page. */
  async listAllDevices(): Promise<RopeDevice[]> {
    return [...this.devicesByKey.values()];
  }

  async saveDevice(device: RopeDevice): Promise<RopeDevice> {
    this.devicesByKey.set(`${device.memberId}:${device.deviceId}`, device);
    return device;
  }

  // ── enroll tokens ─────────────────────────────────────────────────────
  async createEnrollToken(token: RopeEnrollToken): Promise<RopeEnrollToken> {
    this.enrollTokens.set(token.id, token);
    return token;
  }

  /** Cross-partition by design — the client presents only the token, not its owner. */
  async findEnrollToken(token: string): Promise<RopeEnrollToken | null> {
    return this.enrollTokens.get(token) ?? null;
  }

  async markEnrollTokenUsed(token: string, usedAt: string): Promise<void> {
    const existing = this.enrollTokens.get(token);
    if (existing) this.enrollTokens.set(token, { ...existing, usedAt });
  }

  // ── seq (anti-replay) ─────────────────────────────────────────────────
  async getLastSeq(memberId: string, deviceId: string): Promise<number> {
    return this.seqCounters.get(`${memberId}:${deviceId}`)?.lastSeq ?? 0;
  }

  async setLastSeq(memberId: string, deviceId: string, seq: number): Promise<void> {
    const id = `${memberId}:${deviceId}`;
    this.seqCounters.set(id, {
      id,
      memberId,
      deviceId,
      lastSeq: seq,
      updatedAt: new Date().toISOString(),
    });
  }

  // ── events (audit trail) ──────────────────────────────────────────────
  async appendEvent(event: RopeEvent): Promise<RopeEvent> {
    this.events.push(event);
    return event;
  }

  /** Idempotent-retry support: an exact duplicate (memberId, deviceId, seq) returns the original. */
  async findEvent(memberId: string, deviceId: string, seq: number): Promise<RopeEvent | null> {
    return (
      this.events.find(
        (e) => e.memberId === memberId && e.deviceId === deviceId && e.seq === seq,
      ) ?? null
    );
  }

  /**
   * Envelopes still holding a verbatim body — rows written before ingest started
   * digesting. `memberId` null is every member in the org, which is what the
   * backfill tool wants. Bounded: the caller digests the page it gets and asks
   * again until this comes back empty, since a digested row stops matching.
   */
  async listEventsWithStoredBody(memberId: string | null, limit: number): Promise<RopeEvent[]> {
    return this.events
      .filter((e) => (memberId === null || e.memberId === memberId) && !!e.body)
      .slice(0, limit);
  }

  async countEventsWithStoredBody(memberId: string | null): Promise<number> {
    return this.events.filter((e) => (memberId === null || e.memberId === memberId) && !!e.body)
      .length;
  }

  /** Replace a stored envelope with its digested form, keeping the original 90-day expiry. */
  async saveDigestedEvent(event: RopeEvent): Promise<void> {
    const at = this.events.findIndex((e) => e.id === event.id);
    if (at >= 0) this.events[at] = event;
  }

  // ── snapshots (materialized read model) ──────────────────────────────
  async getSnapshot(memberId: string): Promise<DevSnapshot | null> {
    return this.snapshots.get(memberId) ?? null;
  }

  async saveSnapshot(snapshot: DevSnapshot): Promise<DevSnapshot> {
    this.snapshots.set(snapshot.id, snapshot);
    return snapshot;
  }

  async listAllSnapshots(): Promise<DevSnapshot[]> {
    return [...this.snapshots.values()];
  }

  /** Snapshots for a named set of members — the roster-scoped read. */
  async listSnapshotsForMembers(memberIds: string[]): Promise<DevSnapshot[]> {
    const out: DevSnapshot[] = [];
    for (const memberId of new Set(memberIds)) {
      const snap = this.snapshots.get(memberId);
      if (snap) out.push(snap);
    }
    return out;
  }

  // ── napster profiles (per-member omniagent + knowledge base) ──────────
  async findNapsterProfile(memberId: string): Promise<RopeNapsterProfile | null> {
    return this.napsterProfiles.get(memberId) ?? null;
  }

  async saveNapsterProfile(profile: RopeNapsterProfile): Promise<RopeNapsterProfile> {
    this.napsterProfiles.set(profile.memberId, profile);
    return profile;
  }

  /** Every provisioned member — the daily KB drift resync iterates these. */
  async listAllNapsterProfiles(): Promise<RopeNapsterProfile[]> {
    return [...this.napsterProfiles.values()];
  }

  /** Admin re-provision: forget the profile so the next call creates a fresh agent. */
  async deleteNapsterProfile(memberId: string): Promise<void> {
    this.napsterProfiles.delete(memberId);
  }

  // ── progress stories (generated summaries, cached per member+window) ──────
  async getStory(memberId: string, windowFrom: string): Promise<ProgressStory | null> {
    return this.stories.get(`${memberId}:${windowFrom}`) ?? null;
  }

  async saveStory(story: ProgressStory): Promise<ProgressStory> {
    this.stories.set(`${story.memberId}:${story.windowFrom}`, story);
    return story;
  }

  /** One member's stories across every window — a narrative cites nothing, so
   *  retroactive privacy has to reach all of them. */
  async listStoriesForMember(memberId: string): Promise<ProgressStory[]> {
    return [...this.stories.values()].filter((s) => s.memberId === memberId);
  }

  async deleteStory(memberId: string, windowFrom: string): Promise<void> {
    this.stories.delete(`${memberId}:${windowFrom}`);
  }

  // ── work reports (structured, rubric-scored — the story's successor) ──────
  // Non-week labels get their own key — see the postgres twin. The label used
  // to be part of the SAVE key only, which made every Today/Month/Quarter push
  // write-only: saved suffixed, read unsuffixed, found by nobody.
  private reportKey(memberId: string, windowFrom: string, windowLabel?: string): string {
    const suffix = windowLabel && windowLabel !== 'This Week' ? `:${windowLabel}` : '';
    return `${memberId}:${windowFrom}${suffix}`;
  }

  async getReport(
    memberId: string,
    windowFrom: string,
    windowLabel?: string,
  ): Promise<WorkReport | null> {
    const exact =
      this.reports.get(this.reportKey(memberId, windowFrom, windowLabel)) ??
      // Rows from before the label joined the read key live unsuffixed.
      this.reports.get(this.reportKey(memberId, windowFrom)) ??
      null;
    if (exact || windowLabel !== 'This Week') return exact;
    // A week ask misses when the report was keyed to another machine's Monday
    // — same range rule as listReportsForWindow, scoped to one member, so an
    // IST member's report answers a US manager instead of "no report yet".
    // Week-or-null labels only, mirroring the postgres twin's SQL: on a Monday
    // a 'Today' row shares the week's windowFrom and must never answer.
    const mine = [...this.reports.values()].filter(
      (r) => r.memberId === memberId && (!r.windowLabel || r.windowLabel === 'This Week'),
    );
    return matchWeekReports(mine, windowFrom)[0] ?? null;
  }

  async saveReport(report: WorkReport): Promise<WorkReport> {
    this.reports.set(
      this.reportKey(report.memberId, report.windowFrom, report.windowLabel),
      report,
    );
    return report;
  }

  /**
   * Every member's report for one window — the digest's raw material. This is
   * the one cross-member read in the file; it stays tenant-scoped like every
   * other query because the org predicate is applied inside the base repository.
   */
  async listReportsForWindow(windowFrom: string): Promise<WorkReport[]> {
    return matchWeekReports([...this.reports.values()], windowFrom);
  }

  /** One member's reports across every window — how retroactive privacy finds
   *  the ones citing a session the member has since marked private. */
  async listReportsForMember(memberId: string): Promise<WorkReport[]> {
    return [...this.reports.values()].filter((r) => r.memberId === memberId);
  }

  async deleteReport(memberId: string, windowFrom: string, windowLabel?: string): Promise<void> {
    // Both keys: a retraction that misses the suffixed row would leave the
    // retracted session cited in a report anyone with the label can read.
    this.reports.delete(this.reportKey(memberId, windowFrom, windowLabel));
    this.reports.delete(this.reportKey(memberId, windowFrom));
  }

  /** Every stored report — the history the scoping reference is built from. */
  async listAllReports(): Promise<WorkReport[]> {
    return [...this.reports.values()];
  }

  // ── team digest (one per org per window) ──────────────────────────────────
  async getDigest(windowFrom: string): Promise<TeamDigest | null> {
    return this.digests.get(windowFrom) ?? null;
  }

  async saveDigest(digest: TeamDigest): Promise<TeamDigest> {
    this.digests.set(digest.windowFrom, digest);
    return digest;
  }

  /** Every window's digest for this org — retroactive privacy has to check each
   *  one for an item citing the session, not just the current window. */
  async listAllDigests(): Promise<TeamDigest[]> {
    return [...this.digests.values()];
  }

  async deleteDigest(windowFrom: string): Promise<void> {
    this.digests.delete(windowFrom);
  }

  // ── manager adjustments (score overrides, acknowledgements) ───────────────
  async listAdjustments(): Promise<ManagerAdjustment[]> {
    return [...this.adjustments.values()];
  }

  async saveAdjustment(adj: ManagerAdjustment): Promise<ManagerAdjustment> {
    const existing = this.adjustments.get(adj.itemKey);
    const merged = existing ? { ...existing, ...adj } : adj;
    this.adjustments.set(adj.itemKey, merged);
    return merged;
  }

  async deleteAdjustment(itemKey: string): Promise<void> {
    this.adjustments.delete(itemKey);
  }

  // ── canonical projects (one doc per real project, per org) ────────────────
  async listProjects(): Promise<RopeProject[]> {
    return [...this.projects.values()];
  }

  async saveProject(project: RopeProject): Promise<RopeProject> {
    this.projects.set(project.id, project);
    return project;
  }

  async deleteProject(projectKey: string): Promise<void> {
    this.projects.delete(projectKey);
  }

  // ── project docs (PRD + decision log, one current + one prev per kind) ────
  async getProjectDoc(projectKey: string, kind: ProjectDocKind): Promise<ProjectDoc | null> {
    return this.projectDocs.get(`${projectKey}:${kind}`) ?? null;
  }

  async getPrevProjectDoc(projectKey: string, kind: ProjectDocKind): Promise<ProjectDoc | null> {
    return this.projectDocs.get(`${projectKey}:${kind}:prev`) ?? null;
  }

  async saveProjectDoc(doc: ProjectDoc): Promise<ProjectDoc> {
    this.projectDocs.set(`${doc.projectKey}:${doc.kind}`, doc);
    return doc;
  }

  /** The displaced revision — the service copies current here before writing the new one. */
  async savePrevProjectDoc(doc: ProjectDoc): Promise<void> {
    this.projectDocs.set(`${doc.projectKey}:${doc.kind}:prev`, doc);
  }

  /** Every current doc in the org (prev revisions excluded) — the retraction sweep's read. */
  async listProjectDocs(): Promise<ProjectDoc[]> {
    return [...this.projectDocs.entries()].filter(([k]) => !k.endsWith(':prev')).map(([, d]) => d);
  }

  /** Retraction reaches the displaced revision too — it cites the same sessions. */
  async deletePrevProjectDoc(projectKey: string, kind: ProjectDocKind): Promise<void> {
    this.projectDocs.delete(`${projectKey}:${kind}:prev`);
  }

  async deleteProjectDocs(projectKey: string): Promise<void> {
    for (const kind of ['prd', 'decisions'] as const) {
      this.projectDocs.delete(`${projectKey}:${kind}`);
      this.projectDocs.delete(`${projectKey}:${kind}:prev`);
    }
  }

  // ── project access (collaboration grants) ─────────────────────────────────
  async getProjectAccess(projectKey: string, memberId: string): Promise<ProjectAccess | null> {
    return this.projectAccess.get(`${projectKey}:${memberId}`) ?? null;
  }

  async saveProjectAccess(grant: ProjectAccess): Promise<ProjectAccess> {
    this.projectAccess.set(`${grant.projectKey}:${grant.memberId}`, grant);
    return grant;
  }

  /** Every grant on one project, whatever its status — the collaborators panel. */
  async listProjectAccessForProject(projectKey: string): Promise<ProjectAccess[]> {
    return [...this.projectAccess.values()].filter((g) => g.projectKey === projectKey);
  }

  /** Every grant naming one member — their pending invitations and active access. */
  async listProjectAccessForMember(memberId: string): Promise<ProjectAccess[]> {
    return [...this.projectAccess.values()].filter((g) => g.memberId === memberId);
  }

  /** Removing a project takes its grants with it — no orphan may outlive it. */
  async deleteProjectAccessForProject(projectKey: string): Promise<void> {
    for (const [k, g] of [...this.projectAccess.entries()]) {
      if (g.projectKey === projectKey) this.projectAccess.delete(k);
    }
  }

  // ── transcripts (Tier 2 — encrypted chunks + per-session index) ───────────
  async getTranscriptIndex(sessionId: string): Promise<RopeTranscriptIndex | null> {
    return this.transcriptIndexes.get(sessionId) ?? null;
  }

  async saveTranscriptIndex(index: RopeTranscriptIndex): Promise<void> {
    this.transcriptIndexes.set(index.sessionId, index);
  }

  /** `searchText` feeds the postgres search sidecar only — never stored. */
  async saveTranscriptChunk(chunk: RopeTranscriptChunk, _searchText?: string): Promise<void> {
    this.transcriptChunks.set(chunk.id, chunk);
  }

  async listTranscriptChunks(sessionId: string): Promise<RopeTranscriptChunk[]> {
    return [...this.transcriptChunks.values()]
      .filter((c) => c.sessionId === sessionId)
      .sort((a, b) => a.chunkIndex - b.chunkIndex);
  }

  /** Retraction, purge, the floor and the session cap all end up here. */
  async deleteTranscripts(sessionIds: string[]): Promise<void> {
    const gone = new Set(sessionIds);
    for (const [id, c] of [...this.transcriptChunks]) {
      if (gone.has(c.sessionId)) this.transcriptChunks.delete(id);
    }
    for (const id of sessionIds) this.transcriptIndexes.delete(id);
  }

  async appendTranscriptAccess(entry: RopeTranscriptAccess): Promise<void> {
    // Upsert on id, mirroring the postgres store — a window-keyed prep id
    // throttles to one row per window instead of one per tick.
    const i = this.transcriptAccess.findIndex((a) => a.id === entry.id);
    if (i >= 0) this.transcriptAccess[i] = entry;
    else this.transcriptAccess.push(entry);
  }

  /** Reads of THIS member's conversations, newest first — the who-viewed list. */
  async listTranscriptAccessForMember(
    memberId: string,
    limit = 200,
  ): Promise<RopeTranscriptAccess[]> {
    return this.transcriptAccess
      .filter((a) => a.memberId === memberId)
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit);
  }

  // ── 1:1 prep cards ────────────────────────────────────────────────────────
  async getPrep(memberId: string, windowFrom: string): Promise<OneOnOnePrep | null> {
    return this.preps.get(`${memberId}:${windowFrom}`) ?? null;
  }

  async savePrep(prep: OneOnOnePrep): Promise<OneOnOnePrep> {
    this.preps.set(`${prep.memberId}:${prep.windowFrom}`, prep);
    return prep;
  }

  /** One member's prep cards across every window — prose built from their
   *  sessions, citing none of them, so retraction reaches all of them. */
  async listPrepsForMember(memberId: string): Promise<OneOnOnePrep[]> {
    return [...this.preps.values()].filter((p) => p.memberId === memberId);
  }

  async deletePrep(memberId: string, windowFrom: string): Promise<void> {
    this.preps.delete(`${memberId}:${windowFrom}`);
  }
}
