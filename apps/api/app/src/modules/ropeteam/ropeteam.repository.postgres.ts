import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { currentOrgId } from '../../common/context/org-context.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { RopeteamRepository } from './ropeteam.repository.js';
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
    return this.base.queryDocs<RopeDevice>(`type = $1`, [DOC_TYPE.ROPE_DEVICE]);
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
    const rows = await this.base.queryDocs<DevSnapshot>(`type = $1`, [DOC_TYPE.ROPE_SNAPSHOT]);
    return rows.map((r) => ({ ...r, id: r.id.replace(/^snapshot:/, '') }));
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
    const rows = await this.base.queryDocs<RopeNapsterProfile>(`type = $1`, [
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
    const doc =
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
    // Range-matched: each desktop keys its week to that laptop's Monday, up to
    // a day either side of the org bucket. Old builds send no windowLabel, so
    // a null-label row counts as week when it SPANS one — a Today report
    // spans under a day, so duration separates them.
    const from = new Date(windowFrom).getTime();
    const lo = new Date(from - 26 * 3600e3).toISOString();
    const hi = new Date(from + 26 * 3600e3).toISOString();
    const docs = await this.base.queryDocs<WorkReport>(
      `type = $1 AND ((doc->>'windowFrom' = $2) OR
        (doc->>'windowFrom' >= $3 AND doc->>'windowFrom' <= $4 AND
         (doc->>'windowLabel' = 'This Week' OR doc->>'windowLabel' IS NULL)))`,
      [DOC_TYPE.ROPE_REPORT, windowFrom, lo, hi],
    );
    // A null-label row (old build) is a WEEK report when its key sits where a
    // real timezone's Monday can sit: -26h (west of the org tz's date line
    // edge) to +14h. A Today report from the org tz lands at +24h the next
    // day, safely outside. Span is useless here — windowTo is the generation
    // time, so a week report generated on Monday spans under a day.
    const weekish = (d: WorkReport) => {
      if (d.windowLabel === 'This Week') return true;
      if (d.windowLabel) return false;
      const off = Date.parse(d.windowFrom) - from;
      return off >= -26 * 3600e3 && off <= 14 * 3600e3;
    };
    const candidates = docs.filter((d) => d.windowFrom === windowFrom || weekish(d));
    // One row per member: exact bucket beats range, week-shaped beats not,
    // then freshest.
    const rank = (d: WorkReport) => (d.windowFrom === windowFrom ? 2 : 0) + (weekish(d) ? 1 : 0);
    const byMember = new Map<string, WorkReport>();
    for (const d of candidates) {
      const cur = byMember.get(d.memberId);
      if (
        !cur ||
        rank(d) > rank(cur) ||
        (rank(d) === rank(cur) && (d.createdAt ?? '') > (cur.createdAt ?? ''))
      ) {
        byMember.set(d.memberId, d);
      }
    }
    return [...byMember.values()].map((d) => ({ ...d, id: `${d.memberId}:${d.windowFrom}` }));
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
    const docs = await this.base.queryDocs<WorkReport>(`type = $1`, [DOC_TYPE.ROPE_REPORT]);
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
    const docs = await this.base.queryDocs<TeamDigest>(`type = $1`, [DOC_TYPE.ROPE_DIGEST]);
    return docs.map((d) => ({ ...d, id: d.windowFrom }));
  }

  override async deleteDigest(windowFrom: string): Promise<void> {
    await this.base.pointDelete(DOC_TYPE.ROPE_DIGEST, this.digestDocId(windowFrom), currentOrgId());
  }

  // ── manager adjustments ───────────────────────────────────────────────────
  // pk = org, like the digest: a correction is a management fact about the work,
  // not a fact about the member it happens to concern.
  override async listAdjustments(): Promise<ManagerAdjustment[]> {
    return this.base.queryDocs<ManagerAdjustment>(`type = $1`, [DOC_TYPE.ROPE_ADJUSTMENT]);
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
