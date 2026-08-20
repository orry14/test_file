import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { currentOrgId } from '../../common/context/org-context.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { matchWeekReports, weekMatchBounds } from './report-week-match.js';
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

/** Raw Tier-1 events expire after 90 days per SYNC-PROTOCOL.md §6. */
const EVENT_TTL_SECONDS = 90 * 24 * 60 * 60;

/**
 * Postgres-backed Rope Team repository.
 *
 *   RopeDevice        — id = deviceId,                        pk = memberId
 *   RopeEnrollToken   — id = the token itself,                pk = memberId
 *   RopeSeqCounter    — id = `${memberId}:${deviceId}`,       pk = memberId
 *   RopeEvent         — id = `${memberId}:${deviceId}:${seq}`, pk = memberId, ttl = 90 days
 *   DevSnapshot       — id = `snapshot:${memberId}`,          pk = memberId
 *   RopeNapsterProfile— id = `napster:${memberId}`,           pk = memberId
 *
 * Snapshot/profile ids are prefixed because a bare (pk=memberId, id=memberId)
 * would collide with the User row's own coordinate — the base upsert's
 * type-collision guard would (correctly) refuse it. The domain-facing `id`
 * stays the bare memberId; only the storage id differs, restored on read.
 */
@Injectable()
export class PostgresRopeteamRepository extends RopeteamRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  // ── devices ───────────────────────────────────────────────────────────
  override async findDevice(memberId: string, deviceId: string): Promise<RopeDevice | null> {
    return this.base.pointRead<RopeDevice>(DOC_TYPE.ROPE_DEVICE, deviceId, memberId);
  }

  override async listDevicesForMember(memberId: string): Promise<RopeDevice[]> {
    return this.base.queryDocs<RopeDevice>(`type = $1 AND doc->>'memberId' = $2`, [
      DOC_TYPE.ROPE_DEVICE,
      memberId,
    ]);
  }

  override async saveDevice(device: RopeDevice): Promise<RopeDevice> {
    return this.base.upsert(DOC_TYPE.ROPE_DEVICE, device.memberId, device);
  }

  override async listAllDevices(): Promise<RopeDevice[]> {
    return this.base.queryAllDocs<RopeDevice>(`type = $1`, [DOC_TYPE.ROPE_DEVICE]);
  }

  // ── enroll tokens ─────────────────────────────────────────────────────
  override async createEnrollToken(token: RopeEnrollToken): Promise<RopeEnrollToken> {
    return this.base.upsert(DOC_TYPE.ROPE_ENROLL_TOKEN, token.memberId, token);
  }

  override async findEnrollToken(token: string): Promise<RopeEnrollToken | null> {
    const rows = await this.base.queryDocs<RopeEnrollToken>(
      `type = $1 AND id = $2`,
      [DOC_TYPE.ROPE_ENROLL_TOKEN, token],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async markEnrollTokenUsed(token: string, usedAt: string): Promise<void> {
    const existing = await this.findEnrollToken(token);
    if (existing)
      await this.base.upsert(DOC_TYPE.ROPE_ENROLL_TOKEN, existing.memberId, {
        ...existing,
        usedAt,
      });
  }

  // ── seq (anti-replay) ─────────────────────────────────────────────────
  override async getLastSeq(memberId: string, deviceId: string): Promise<number> {
    const row = await this.base.pointRead<RopeSeqCounter>(
      DOC_TYPE.ROPE_SEQ,
      `${memberId}:${deviceId}`,
      memberId,
    );
    return row?.lastSeq ?? 0;
  }

  override async setLastSeq(memberId: string, deviceId: string, seq: number): Promise<void> {
    const id = `${memberId}:${deviceId}`;
    await this.base.upsert<RopeSeqCounter>(DOC_TYPE.ROPE_SEQ, memberId, {
      id,
      memberId,
      deviceId,
      lastSeq: seq,
      updatedAt: new Date().toISOString(),
    });
  }

  // ── events (audit trail) ──────────────────────────────────────────────
  override async appendEvent(event: RopeEvent): Promise<RopeEvent> {
    // TTL via expires_at (base.upsert), not a doc field — the row auto-reaps at 90 days.
    return this.base.upsert(DOC_TYPE.ROPE_EVENT, event.memberId, event, {
      ttlSeconds: EVENT_TTL_SECONDS,
    });
  }

  override async findEvent(
    memberId: string,
    deviceId: string,
    seq: number,
  ): Promise<RopeEvent | null> {
    return this.base.pointRead<RopeEvent>(
      DOC_TYPE.ROPE_EVENT,
      `${memberId}:${deviceId}:${seq}`,
      memberId,
    );
  }

  /**
   * Filtering in SQL, not in Node: a member accumulates an envelope every 45
   * seconds, so 90 days is six figures of rows and loading them to test a field
   * is not an option. A digested row has no `body` and stops matching — which is
   * what lets the caller page until this returns nothing without an offset, and
   * makes a repeat pass one empty query.
   */
  override async listEventsWithStoredBody(
    memberId: string | null,
    limit: number,
  ): Promise<RopeEvent[]> {
    const [where, params] = this.storedBodyPredicate(memberId);
    return this.base.queryDocs<RopeEvent>(where, params, { limit });
  }

  override async countEventsWithStoredBody(memberId: string | null): Promise<number> {
    const [where, params] = this.storedBodyPredicate(memberId);
    return this.base.count(where, params);
  }

  /** `pk = $2` rides the (org_id, type, pk) index when a member is named. */
  private storedBodyPredicate(memberId: string | null): [string, unknown[]] {
    const stored = `jsonb_typeof(doc->'body') = 'object'`;
    return memberId === null
      ? [`type = $1 AND ${stored}`, [DOC_TYPE.ROPE_EVENT]]
      : [`type = $1 AND pk = $2 AND ${stored}`, [DOC_TYPE.ROPE_EVENT, memberId]];
  }

  override async saveDigestedEvent(event: RopeEvent): Promise<void> {
    // No ttlSeconds on purpose: an UPDATE without one PRESERVES expires_at, so
    // digesting a row doesn't restart the 90 days it was already counting down.
    await this.base.upsert(DOC_TYPE.ROPE_EVENT, event.memberId, event);
  }

  // ── snapshots (materialized read model) ──────────────────────────────
  private snapshotDocId(memberId: string): string {
    return `snapshot:${memberId}`;
  }

  override async getSnapshot(memberId: string): Promise<DevSnapshot | null> {
    const doc = await this.base.pointRead<DevSnapshot>(
      DOC_TYPE.ROPE_SNAPSHOT,
      this.snapshotDocId(memberId),
      memberId,
    );
    return doc ? { ...doc, id: memberId } : null;
  }

  override async saveSnapshot(snapshot: DevSnapshot): Promise<DevSnapshot> {
    const stored = await this.base.upsert(DOC_TYPE.ROPE_SNAPSHOT, snapshot.id, {
      ...snapshot,
      id: this.snapshotDocId(snapshot.id),
    });
    return { ...stored, id: snapshot.id };
  }

  override async listAllSnapshots(): Promise<DevSnapshot[]> {
    // PAGED, deliberately. queryDocs applies DEFAULT_PAGE_SIZE whether or not a
    // caller asks for a limit, so the unpaged version of this silently returned
    // the first 1000 snapshots and no more — every consumer (the digest, doc
    // evidence, overlap) would have gone quietly WRONG rather than slow once an
    // org passed a thousand members. Same loop listProjectDocs already uses.
    const out = await this.base.queryAllDocs<DevSnapshot>(`type = $1`, [DOC_TYPE.ROPE_SNAPSHOT]);
    return out.map((r) => ({ ...r, id: r.id.replace(/^snapshot:/, '') }));
  }

  /**
   * Snapshots for a NAMED set of members — point reads, not a scan.
   *
   * A project roster is a handful of people inside an org that may hold
   * thousands, so the readers that only care about one project ask for exactly
   * those rows. Correct at any org size, and it never pays for the roster it
   * does not want.
   */
  override async listSnapshotsForMembers(memberIds: string[]): Promise<DevSnapshot[]> {
    const out: DevSnapshot[] = [];
    for (const memberId of new Set(memberIds)) {
      const snap = await this.getSnapshot(memberId);
      if (snap) out.push(snap);
    }
    return out;
  }

  // ── napster profiles (per-member omniagent + knowledge base) ──────────
  private napsterDocId(memberId: string): string {
    return `napster:${memberId}`;
  }

  override async findNapsterProfile(memberId: string): Promise<RopeNapsterProfile | null> {
    const doc = await this.base.pointRead<RopeNapsterProfile>(
      DOC_TYPE.ROPE_NAPSTER_PROFILE,
      this.napsterDocId(memberId),
      memberId,
    );
    return doc ? { ...doc, id: memberId } : null;
  }

  override async saveNapsterProfile(profile: RopeNapsterProfile): Promise<RopeNapsterProfile> {
    const stored = await this.base.upsert(DOC_TYPE.ROPE_NAPSTER_PROFILE, profile.memberId, {
      ...profile,
      id: this.napsterDocId(profile.memberId),
    });
    return { ...stored, id: profile.memberId };
  }

  override async listAllNapsterProfiles(): Promise<RopeNapsterProfile[]> {
    const rows = await this.base.queryAllDocs<RopeNapsterProfile>(`type = $1`, [
      DOC_TYPE.ROPE_NAPSTER_PROFILE,
    ]);
    return rows.map((r) => ({ ...r, id: r.id.replace(/^napster:/, '') }));
  }

  override async deleteNapsterProfile(memberId: string): Promise<void> {
    await this.base.pointDelete(
      DOC_TYPE.ROPE_NAPSTER_PROFILE,
      this.napsterDocId(memberId),
      memberId,
    );
  }

  // ── progress stories (generated summaries, cached per member+window) ──────
  // One cached story per (member, window) — the id encodes the window start so
  // an upsert overwrites the previous generation. Prefixed ("story:…") for the
  // same collision reason as snapshots. pk = memberId.
  private storyDocId(memberId: string, windowFrom: string): string {
    return `story:${memberId}:${windowFrom}`;
  }

  override async getStory(memberId: string, windowFrom: string): Promise<ProgressStory | null> {
    const doc = await this.base.pointRead<ProgressStory>(
      DOC_TYPE.ROPE_STORY,
      this.storyDocId(memberId, windowFrom),
      memberId,
    );
    return doc ? { ...doc, id: `${memberId}:${windowFrom}` } : null;
  }

  override async saveStory(story: ProgressStory): Promise<ProgressStory> {
    const stored = await this.base.upsert(DOC_TYPE.ROPE_STORY, story.memberId, {
      ...story,
      id: this.storyDocId(story.memberId, story.windowFrom),
    });
    return { ...stored, id: `${story.memberId}:${story.windowFrom}` };
  }

  override async listStoriesForMember(memberId: string): Promise<ProgressStory[]> {
    const docs = await this.base.queryDocs<ProgressStory>(`type = $1 AND doc->>'memberId' = $2`, [
      DOC_TYPE.ROPE_STORY,
      memberId,
    ]);
    return docs.map((d) => ({ ...d, id: `${d.memberId}:${d.windowFrom}` }));
  }

  override async deleteStory(memberId: string, windowFrom: string): Promise<void> {
    await this.base.pointDelete(
      DOC_TYPE.ROPE_STORY,
      this.storyDocId(memberId, windowFrom),
      memberId,
    );
  }

  // ── work reports (structured, rubric-scored) ──────────────────────────────
  // Same keying as stories: one per (member, window), the window start in the id
  // so an upsert replaces the previous generation. pk = memberId.
  private reportDocId(memberId: string, windowFrom: string, windowLabel?: string): string {
    // On a Monday, "Today" and "This Week" share a windowFrom, so keying on
    // (member, from) alone let the Today sweep overwrite the week report
    // minutes later. Non-week labels get their own key; reads by (member,
    // from) still return the week row, which on a Monday is the same window.
    const suffix = windowLabel && windowLabel !== 'This Week' ? `:${windowLabel}` : '';
    return `report:${memberId}:${windowFrom}${suffix}`;
  }

  override async getReport(
    memberId: string,
    windowFrom: string,
    windowLabel?: string,
  ): Promise<WorkReport | null> {
    // The label used to be part of the SAVE key only, which made every
    // Today/Month/Quarter push write-only: saved suffixed, read unsuffixed,
    // found by nobody. The unsuffixed retry keeps rows from before the label
    // joined the read key (server fallbacks, old builds) reachable.
    let doc =
      (await this.base.pointRead<WorkReport>(
        DOC_TYPE.ROPE_REPORT,
        this.reportDocId(memberId, windowFrom, windowLabel),
        memberId,
      )) ??
      (windowLabel && windowLabel !== 'This Week'
        ? await this.base.pointRead<WorkReport>(
            DOC_TYPE.ROPE_REPORT,
            this.reportDocId(memberId, windowFrom),
            memberId,
          )
        : null);
    if (!doc && windowLabel === 'This Week') {
      // A week ask misses when the report was keyed to another machine's
      // Monday — same range rule as listReportsForWindow, scoped to one
      // member, so an IST member's report answers a US manager instead of
      // "no report yet" (and the server stops paying to regenerate it).
      const { lo, hi } = weekMatchBounds(windowFrom);
      const docs = await this.base.queryDocs<WorkReport>(
        `type = $1 AND doc->>'memberId' = $2 AND
          doc->>'windowFrom' >= $3 AND doc->>'windowFrom' <= $4 AND
          (doc->>'windowLabel' = 'This Week' OR doc->>'windowLabel' IS NULL)`,
        [DOC_TYPE.ROPE_REPORT, memberId, lo, hi],
      );
      doc = matchWeekReports(docs, windowFrom)[0] ?? null;
    }
    return doc ? { ...doc, id: `${memberId}:${windowFrom}` } : null;
  }

  override async saveReport(report: WorkReport): Promise<WorkReport> {
    const stored = await this.base.upsert(DOC_TYPE.ROPE_REPORT, report.memberId, {
      ...report,
      id: this.reportDocId(report.memberId, report.windowFrom, report.windowLabel),
    });
    return { ...stored, id: `${report.memberId}:${report.windowFrom}` };
  }

  override async listReportsForWindow(windowFrom: string): Promise<WorkReport[]> {
    const { lo, hi } = weekMatchBounds(windowFrom);
    const docs = await this.base.queryDocs<WorkReport>(
      `type = $1 AND ((doc->>'windowFrom' = $2) OR
        (doc->>'windowFrom' >= $3 AND doc->>'windowFrom' <= $4 AND
         (doc->>'windowLabel' = 'This Week' OR doc->>'windowLabel' IS NULL)))`,
      [DOC_TYPE.ROPE_REPORT, windowFrom, lo, hi],
    );
    return matchWeekReports(docs, windowFrom).map((d) => ({
      ...d,
      id: `${d.memberId}:${d.windowFrom}`,
    }));
  }

  override async listReportsForMember(memberId: string): Promise<WorkReport[]> {
    const docs = await this.base.queryDocs<WorkReport>(`type = $1 AND doc->>'memberId' = $2`, [
      DOC_TYPE.ROPE_REPORT,
      memberId,
    ]);
    return docs.map((d) => ({ ...d, id: `${d.memberId}:${d.windowFrom}` }));
  }

  override async deleteReport(
    memberId: string,
    windowFrom: string,
    windowLabel?: string,
  ): Promise<void> {
    // Both keys: a retraction that misses the suffixed row would leave the
    // retracted session cited in a report anyone with the label can read.
    await this.base.pointDelete(
      DOC_TYPE.ROPE_REPORT,
      this.reportDocId(memberId, windowFrom, windowLabel),
      memberId,
    );
    await this.base.pointDelete(
      DOC_TYPE.ROPE_REPORT,
      this.reportDocId(memberId, windowFrom),
      memberId,
    );
  }

  override async listAllReports(): Promise<WorkReport[]> {
    const docs = await this.base.queryAllDocs<WorkReport>(`type = $1`, [DOC_TYPE.ROPE_REPORT]);
    return docs.map((d) => ({ ...d, id: `${d.memberId}:${d.windowFrom}` }));
  }

  // ── team digest (one per org per window) ──────────────────────────────────
  // pk is the org itself rather than a member: the digest belongs to the tenant,
  // not to any one person, and nothing about it is per-member addressable.
  private digestDocId(windowFrom: string): string {
    return `digest:${windowFrom}`;
  }

  override async getDigest(windowFrom: string): Promise<TeamDigest | null> {
    const orgId = currentOrgId();
    const doc = await this.base.pointRead<TeamDigest>(
      DOC_TYPE.ROPE_DIGEST,
      this.digestDocId(windowFrom),
      orgId,
    );
    return doc ? { ...doc, id: windowFrom } : null;
  }

  override async saveDigest(digest: TeamDigest): Promise<TeamDigest> {
    const orgId = currentOrgId();
    const stored = await this.base.upsert(DOC_TYPE.ROPE_DIGEST, orgId, {
      ...digest,
      id: this.digestDocId(digest.windowFrom),
    });
    return { ...stored, id: digest.windowFrom };
  }

  override async listAllDigests(): Promise<TeamDigest[]> {
    const docs = await this.base.queryAllDocs<TeamDigest>(`type = $1`, [DOC_TYPE.ROPE_DIGEST]);
    return docs.map((d) => ({ ...d, id: d.windowFrom }));
  }

  override async deleteDigest(windowFrom: string): Promise<void> {
    await this.base.pointDelete(DOC_TYPE.ROPE_DIGEST, this.digestDocId(windowFrom), currentOrgId());
  }

  // ── canonical projects ────────────────────────────────────────────────────
  // pk = org, like the digest: a project is an org-level fact. The `project:`
  // prefix keeps (pk, id) unique against digest:/adj: rows sharing pk=orgId.
  override async listProjects(): Promise<RopeProject[]> {
    // Paged to completion: queryDocs caps at 1000 rows, and a silently
    // truncated registry would recreate a missing doc and upsert over the
    // stored one, wiping its aliases and roster.
    const docs: RopeProject[] = [];
    for (let offset = 0; ; offset += 1000) {
      const page = await this.base.queryDocs<RopeProject>(`type = $1`, [DOC_TYPE.ROPE_PROJECT], {
        orderBy: 'id',
        offset,
        limit: 1000,
      });
      docs.push(...page);
      if (page.length < 1000) break;
    }
    return docs.map((d) => ({ ...d, id: d.id.replace(/^project:/, '') }));
  }

  override async saveProject(project: RopeProject): Promise<RopeProject> {
    const stored = await this.base.upsert(DOC_TYPE.ROPE_PROJECT, currentOrgId(), {
      ...project,
      id: `project:${project.id}`,
    });
    return { ...stored, id: project.id };
  }

  override async deleteProject(projectKey: string): Promise<void> {
    await this.base.pointDelete(DOC_TYPE.ROPE_PROJECT, `project:${projectKey}`, currentOrgId());
  }

  // ── project docs ──────────────────────────────────────────────────────────
  // pk = org, like the project itself: the doc describes the work, not any one
  // member. The `projdoc:` prefix keeps (pk, id) unique among pk=orgId rows.
  private projectDocId(projectKey: string, kind: ProjectDocKind, prev = false): string {
    return `projdoc:${projectKey}:${kind}${prev ? ':prev' : ''}`;
  }

  override async getProjectDoc(
    projectKey: string,
    kind: ProjectDocKind,
  ): Promise<ProjectDoc | null> {
    const doc = await this.base.pointRead<ProjectDoc>(
      DOC_TYPE.ROPE_PROJECT_DOC,
      this.projectDocId(projectKey, kind),
      currentOrgId(),
    );
    return doc ? { ...doc, id: `${projectKey}:${kind}` } : null;
  }

  override async getPrevProjectDoc(
    projectKey: string,
    kind: ProjectDocKind,
  ): Promise<ProjectDoc | null> {
    const doc = await this.base.pointRead<ProjectDoc>(
      DOC_TYPE.ROPE_PROJECT_DOC,
      this.projectDocId(projectKey, kind, true),
      currentOrgId(),
    );
    return doc ? { ...doc, id: `${projectKey}:${kind}` } : null;
  }

  override async saveProjectDoc(doc: ProjectDoc): Promise<ProjectDoc> {
    const stored = await this.base.upsert(DOC_TYPE.ROPE_PROJECT_DOC, currentOrgId(), {
      ...doc,
      id: this.projectDocId(doc.projectKey, doc.kind),
    });
    return { ...stored, id: doc.id };
  }

  override async savePrevProjectDoc(doc: ProjectDoc): Promise<void> {
    await this.base.upsert(DOC_TYPE.ROPE_PROJECT_DOC, currentOrgId(), {
      ...doc,
      id: this.projectDocId(doc.projectKey, doc.kind, true),
    });
  }

  override async listProjectDocs(): Promise<ProjectDoc[]> {
    // Paged like listProjects; prev revisions filtered out by id suffix.
    const docs: ProjectDoc[] = [];
    for (let offset = 0; ; offset += 1000) {
      const page = await this.base.queryDocs<ProjectDoc>(`type = $1`, [DOC_TYPE.ROPE_PROJECT_DOC], {
        orderBy: 'id',
        offset,
        limit: 1000,
      });
      docs.push(...page);
      if (page.length < 1000) break;
    }
    return docs
      .filter((d) => !d.id.endsWith(':prev'))
      .map((d) => ({ ...d, id: `${d.projectKey}:${d.kind}` }));
  }

  override async deletePrevProjectDoc(projectKey: string, kind: ProjectDocKind): Promise<void> {
    await this.base.pointDelete(
      DOC_TYPE.ROPE_PROJECT_DOC,
      this.projectDocId(projectKey, kind, true),
      currentOrgId(),
    );
  }

  // ── project access (collaboration grants) ─────────────────────────────────
  // Stored under the org partition like project docs: a grant is an org-level
  // fact about one of its projects, and every read is already org-scoped by the
  // ambient tenant. The id carries both halves so a point read needs no query.
  private projectAccessId(projectKey: string, memberId: string): string {
    return `projaccess:${projectKey}:${memberId}`;
  }

  override async getProjectAccess(
    projectKey: string,
    memberId: string,
  ): Promise<ProjectAccess | null> {
    const doc = await this.base.pointRead<ProjectAccess>(
      DOC_TYPE.ROPE_PROJECT_ACCESS,
      this.projectAccessId(projectKey, memberId),
      currentOrgId(),
    );
    return doc ? { ...doc, id: `${projectKey}:${memberId}` } : null;
  }

  override async saveProjectAccess(grant: ProjectAccess): Promise<ProjectAccess> {
    const stored = await this.base.upsert(DOC_TYPE.ROPE_PROJECT_ACCESS, currentOrgId(), {
      ...grant,
      id: this.projectAccessId(grant.projectKey, grant.memberId),
    });
    return { ...stored, id: grant.id };
  }

  override async listProjectAccessForProject(projectKey: string): Promise<ProjectAccess[]> {
    const rows = await this.base.queryAllDocs<ProjectAccess>(
      `type = $1 AND doc->>'projectKey' = $2`,
      [DOC_TYPE.ROPE_PROJECT_ACCESS, projectKey],
      { orderBy: `doc->>'invitedAt' DESC` },
    );
    return rows.map((g) => ({ ...g, id: `${g.projectKey}:${g.memberId}` }));
  }

  override async listProjectAccessForMember(memberId: string): Promise<ProjectAccess[]> {
    const rows = await this.base.queryAllDocs<ProjectAccess>(
      `type = $1 AND doc->>'memberId' = $2`,
      [DOC_TYPE.ROPE_PROJECT_ACCESS, memberId],
      { orderBy: `doc->>'invitedAt' DESC` },
    );
    return rows.map((g) => ({ ...g, id: `${g.projectKey}:${g.memberId}` }));
  }

  override async deleteProjectAccessForProject(projectKey: string): Promise<void> {
    const orgId = currentOrgId();
    for (const g of await this.listProjectAccessForProject(projectKey)) {
      await this.base.pointDelete(
        DOC_TYPE.ROPE_PROJECT_ACCESS,
        this.projectAccessId(projectKey, g.memberId),
        orgId,
      );
    }
  }

  override async deleteProjectDocs(projectKey: string): Promise<void> {
    const orgId = currentOrgId();
    for (const kind of ['prd', 'decisions'] as const) {
      await this.base.pointDelete(
        DOC_TYPE.ROPE_PROJECT_DOC,
        this.projectDocId(projectKey, kind),
        orgId,
      );
      await this.base.pointDelete(
        DOC_TYPE.ROPE_PROJECT_DOC,
        this.projectDocId(projectKey, kind, true),
        orgId,
      );
    }
  }

  // ── transcripts ───────────────────────────────────────────────────────────
  // pk = memberId, like the snapshot: a conversation is the member's data, and
  // every id is prefixed so it cannot collide with report:/story: rows.
  override async getTranscriptIndex(sessionId: string): Promise<RopeTranscriptIndex | null> {
    const docs = await this.base.queryDocs<RopeTranscriptIndex>(
      `type = $1 AND doc->>'sessionId' = $2`,
      [DOC_TYPE.ROPE_TRANSCRIPT_INDEX, sessionId],
      { limit: 1 },
    );
    return docs[0] ?? null;
  }

  override async saveTranscriptIndex(index: RopeTranscriptIndex): Promise<void> {
    await this.base.upsert(DOC_TYPE.ROPE_TRANSCRIPT_INDEX, index.memberId, {
      ...index,
      id: `transcript-index:${index.sessionId}`,
    });
  }

  override async saveTranscriptChunk(
    chunk: RopeTranscriptChunk,
    searchText?: string,
  ): Promise<void> {
    // The plaintext rides only into the search sidecar; the upsert strips it
    // before the doc — with its ciphertext — is stored.
    await this.base.upsert(DOC_TYPE.ROPE_TRANSCRIPT, chunk.memberId, {
      ...chunk,
      ...(searchText ? { searchText } : {}),
    });
  }

  override async listTranscriptChunks(sessionId: string): Promise<RopeTranscriptChunk[]> {
    const docs = await this.base.queryDocs<RopeTranscriptChunk>(
      `type = $1 AND doc->>'sessionId' = $2`,
      [DOC_TYPE.ROPE_TRANSCRIPT, sessionId],
    );
    return docs.sort((a, b) => a.chunkIndex - b.chunkIndex);
  }

  override async deleteTranscripts(sessionIds: string[]): Promise<void> {
    for (const sessionId of sessionIds) {
      const chunks = await this.base.queryDocs<RopeTranscriptChunk>(
        `type = $1 AND doc->>'sessionId' = $2`,
        [DOC_TYPE.ROPE_TRANSCRIPT, sessionId],
      );
      for (const c of chunks) {
        await this.base.pointDelete(DOC_TYPE.ROPE_TRANSCRIPT, c.id, c.memberId);
      }
      const index = await this.getTranscriptIndex(sessionId);
      if (index) {
        await this.base.pointDelete(
          DOC_TYPE.ROPE_TRANSCRIPT_INDEX,
          `transcript-index:${sessionId}`,
          index.memberId,
        );
      }
    }
  }

  override async appendTranscriptAccess(entry: RopeTranscriptAccess): Promise<void> {
    await this.base.upsert(DOC_TYPE.ROPE_TRANSCRIPT_ACCESS, entry.memberId, entry);
  }

  override async listTranscriptAccessForMember(
    memberId: string,
    limit = 200,
  ): Promise<RopeTranscriptAccess[]> {
    return this.base.queryDocs<RopeTranscriptAccess>(
      `type = $1 AND pk = $2`,
      [DOC_TYPE.ROPE_TRANSCRIPT_ACCESS, memberId],
      { orderBy: `doc->>'at' DESC`, limit },
    );
  }

  // ── manager adjustments ───────────────────────────────────────────────────
  // pk = org, like the digest: a correction is a management fact about the work,
  // not a fact about the member it happens to concern.
  override async listAdjustments(): Promise<ManagerAdjustment[]> {
    return this.base.queryAllDocs<ManagerAdjustment>(`type = $1`, [DOC_TYPE.ROPE_ADJUSTMENT]);
  }

  override async saveAdjustment(adj: ManagerAdjustment): Promise<ManagerAdjustment> {
    const orgId = currentOrgId();
    const existing = await this.base.pointRead<ManagerAdjustment>(
      DOC_TYPE.ROPE_ADJUSTMENT,
      `adj:${adj.itemKey}`,
      orgId,
    );
    return this.base.upsert(DOC_TYPE.ROPE_ADJUSTMENT, orgId, {
      ...(existing ?? {}),
      ...adj,
      id: `adj:${adj.itemKey}`,
    });
  }

  override async deleteAdjustment(itemKey: string): Promise<void> {
    await this.base.pointDelete(DOC_TYPE.ROPE_ADJUSTMENT, `adj:${itemKey}`, currentOrgId());
  }

  // ── 1:1 prep ──────────────────────────────────────────────────────────────
  private prepDocId(memberId: string, windowFrom: string): string {
    return `prep:${memberId}:${windowFrom}`;
  }

  override async getPrep(memberId: string, windowFrom: string): Promise<OneOnOnePrep | null> {
    const doc = await this.base.pointRead<OneOnOnePrep>(
      DOC_TYPE.ROPE_PREP,
      this.prepDocId(memberId, windowFrom),
      memberId,
    );
    return doc ? { ...doc, id: `${memberId}:${windowFrom}` } : null;
  }

  override async savePrep(prep: OneOnOnePrep): Promise<OneOnOnePrep> {
    const stored = await this.base.upsert(DOC_TYPE.ROPE_PREP, prep.memberId, {
      ...prep,
      id: this.prepDocId(prep.memberId, prep.windowFrom),
    });
    return { ...stored, id: `${prep.memberId}:${prep.windowFrom}` };
  }

  override async listPrepsForMember(memberId: string): Promise<OneOnOnePrep[]> {
    const docs = await this.base.queryDocs<OneOnOnePrep>(`type = $1 AND doc->>'memberId' = $2`, [
      DOC_TYPE.ROPE_PREP,
      memberId,
    ]);
    return docs.map((d) => ({ ...d, id: `${d.memberId}:${d.windowFrom}` }));
  }

  override async deletePrep(memberId: string, windowFrom: string): Promise<void> {
    await this.base.pointDelete(DOC_TYPE.ROPE_PREP, this.prepDocId(memberId, windowFrom), memberId);
  }
}
