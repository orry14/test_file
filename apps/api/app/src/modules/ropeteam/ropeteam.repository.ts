import { Injectable } from '@nestjs/common';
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

  // ── work reports (structured, rubric-scored — the story's successor) ──────
  async getReport(memberId: string, windowFrom: string): Promise<WorkReport | null> {
    return this.reports.get(`${memberId}:${windowFrom}`) ?? null;
  }

  async saveReport(report: WorkReport): Promise<WorkReport> {
    this.reports.set(`${report.memberId}:${report.windowFrom}`, report);
    return report;
  }

  /**
   * Every member's report for one window — the digest's raw material. This is
   * the one cross-member read in the file; it stays tenant-scoped like every
   * other query because the org predicate is applied inside the base repository.
   */
  async listReportsForWindow(windowFrom: string): Promise<WorkReport[]> {
    return [...this.reports.values()].filter((r) => r.windowFrom === windowFrom);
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

  // ── 1:1 prep cards ────────────────────────────────────────────────────────
  async getPrep(memberId: string, windowFrom: string): Promise<OneOnOnePrep | null> {
    return this.preps.get(`${memberId}:${windowFrom}`) ?? null;
  }

  async savePrep(prep: OneOnOnePrep): Promise<OneOnOnePrep> {
    this.preps.set(`${prep.memberId}:${prep.windowFrom}`, prep);
    return prep;
  }
}
