import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import type {
  DevSnapshot,
  ProgressStory,
  RopeDevice,
  RopeEnrollToken,
  RopeEvent,
  RopeNapsterProfile,
  RopeSeqCounter,
} from './ropeteam.types.js';

/** Raw Tier-1 events expire after 90 days per SYNC-PROTOCOL.md §6. */
const EVENT_TTL_SECONDS = 90 * 24 * 60 * 60;

/**
 * Cosmos-backed Rope Team repository.
 *
 *   RopeDevice        — id = deviceId,                     pk = memberId
 *   RopeEnrollToken   — id = the token itself,              pk = memberId (looked up cross-partition — the
 *                        client presents only the token, never the owning memberId, mirroring
 *                        CosmosTasksRepository.findById's cross-partition pattern)
 *   RopeSeqCounter    — id = `${memberId}:${deviceId}`,     pk = memberId
 *   RopeEvent         — id = `${memberId}:${deviceId}:${seq}`, pk = memberId, ttl = 90 days
 *   DevSnapshot       — id = memberId,                      pk = memberId
 */
@Injectable()
export class CosmosRopeteamRepository extends RopeteamRepository {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  // ── devices ───────────────────────────────────────────────────────────
  override async findDevice(memberId: string, deviceId: string): Promise<RopeDevice | null> {
    return this.base.pointRead<RopeDevice>(DOC_TYPE.ROPE_DEVICE, deviceId, memberId);
  }

  override async listDevicesForMember(memberId: string): Promise<RopeDevice[]> {
    return this.base.query<RopeDevice>(
      DOC_TYPE.ROPE_DEVICE,
      'SELECT * FROM c WHERE c.type = @docType AND c.memberId = @memberId',
      [{ name: '@memberId', value: memberId }],
    );
  }

  override async saveDevice(device: RopeDevice): Promise<RopeDevice> {
    return this.base.upsert(DOC_TYPE.ROPE_DEVICE, device.memberId, device);
  }

  /** Cross-partition — the admin enrollment page needs every member's devices at once. */
  override async listAllDevices(): Promise<RopeDevice[]> {
    return this.base.query<RopeDevice>(
      DOC_TYPE.ROPE_DEVICE,
      'SELECT * FROM c WHERE c.type = @docType',
    );
  }

  // ── enroll tokens ─────────────────────────────────────────────────────
  override async createEnrollToken(token: RopeEnrollToken): Promise<RopeEnrollToken> {
    return this.base.upsert(DOC_TYPE.ROPE_ENROLL_TOKEN, token.memberId, token);
  }

  override async findEnrollToken(token: string): Promise<RopeEnrollToken | null> {
    const rows = await this.base.query<RopeEnrollToken>(
      DOC_TYPE.ROPE_ENROLL_TOKEN,
      'SELECT * FROM c WHERE c.type = @docType AND c.id = @id',
      [{ name: '@id', value: token }],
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
    return this.base.upsert(DOC_TYPE.ROPE_EVENT, event.memberId, {
      ...event,
      ttl: EVENT_TTL_SECONDS,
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

  // ── snapshots (materialized read model) ──────────────────────────────
  //
  // Storage id is prefixed ("snapshot:<memberId>") because pk=memberId +
  // id=memberId would collide with the User doc's own (pk=userId, id=userId)
  // coordinate — CosmosBaseRepository.upsert's type-collision guard correctly
  // refuses that. The domain-facing DevSnapshot.id stays the bare memberId;
  // only the Cosmos-level id differs, restored on every read below.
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

  /** Cross-partition — the team rollup needs every member's current snapshot at once. */
  override async listAllSnapshots(): Promise<DevSnapshot[]> {
    const rows = await this.base.query<DevSnapshot>(
      DOC_TYPE.ROPE_SNAPSHOT,
      'SELECT * FROM c WHERE c.type = @docType',
    );
    return rows.map((r) => ({ ...r, id: r.id.replace(/^snapshot:/, '') }));
  }

  // ── napster profiles (per-member omniagent + knowledge base) ──────────
  // Same prefixed-id treatment as snapshots: pk=memberId + id=memberId would
  // collide with the User doc's own coordinate.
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

  /** Cross-partition — the daily KB drift resync needs every provisioned member. */
  override async listAllNapsterProfiles(): Promise<RopeNapsterProfile[]> {
    const rows = await this.base.query<RopeNapsterProfile>(
      DOC_TYPE.ROPE_NAPSTER_PROFILE,
      'SELECT * FROM c WHERE c.type = @docType',
    );
    return rows.map((r) => ({ ...r, id: r.id.replace(/^napster:/, '') }));
  }

  override async deleteNapsterProfile(memberId: string): Promise<void> {
    await this.base.pointDelete(this.napsterDocId(memberId), memberId);
  }

  // ── progress stories (generated summaries, cached per member+window) ──────
  // One cached story per (member, window): the id encodes the window so an
  // upsert overwrites the previous generation for that same window. Prefixed
  // ("story:…") for the same reason as snapshots — to avoid the (memberId,
  // memberId) coordinate collision with the User doc. pk = memberId.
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
}
