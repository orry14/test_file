import { Injectable } from '@nestjs/common';
import type { OrgRole } from '../orgs/orgs.types.js';
import { ProjectFileContextService } from './project-file-context.service.js';
import {
  areaFingerprints,
  liveCollisionPairs,
  overlapOf,
  uncommittedShapes,
  type AreaFingerprint,
  type FileShape,
} from './work-overlap.js';
import { normalizeProjectKey } from './project-registry.js';
import { recordOverlapServed } from './collab-metrics.js';

/** Default look-back for "right now". Long enough to span a working day. */
export const DEFAULT_WINDOW_HOURS = 24;
/** Ceiling, so a caller cannot turn the desk signal back into the weekly digest. */
export const MAX_WINDOW_HOURS = 168;
/** Pairs returned. More than a handful is not actionable. */
export const MAX_PAIRS = 10;
/** Shared paths named per pair. */
export const MAX_SHARED_FILES = 20;

/**
 * WHO the other party in an overlap is, stated rather than left to inference.
 *
 * The acceptance audit found the cost of leaving this implicit: the line named
 * only a display name, and in two independent runs Claude concluded the
 * collision was probably the reader's OWN second checkout — "that reads as your
 * own other session rather than a teammate collision" — and discounted a
 * correct warning about a real teammate holding 348 uncommitted lines in the
 * file it was about to edit.
 *
 *  · `other-member`      — a different member of the organization.
 *  · `self-other-device` — the reader's own work from another session.
 *  · `unknown`           — the peer cannot be named to this reader.
 *
 * `self-other-device` cannot currently occur and that is by design, not an
 * omission: snapshots are keyed `pk = memberId, id = memberId`, so every device
 * a person owns merges into ONE snapshot and one fingerprint. The value exists
 * so the renderer states the relationship explicitly instead of implying it,
 * and so this stays true by test rather than by memory.
 */
export type OverlapRelation = 'other-member' | 'self-other-device' | 'unknown';

export interface LiveOverlap {
  peerId: string;
  peerName: string;
  /** What the peer is to the reader. Never inferred from the display name. */
  relation: OverlapRelation;
  project: string;
  projectKey: string;
  /** The exact project-relative paths BOTH of you edited. */
  sharedFiles: string[];
  /** Present when the shared list was clipped. */
  moreSharedFiles: number;
  /** How recently the peer worked in this project, ISO. */
  peerLastActiveAt: string;
  /**
   * How big the peer's UNCOMMITTED work is, per shared file — counts only.
   *
   * Present only for files that are actually shared and for which a measurement
   * exists. A file with no entry has no known shape; that is different from a
   * shape of zero and must not be rendered as one.
   */
  sharedFileShapes?: FileShape[];
}

/**
 * "Is anyone else in the files I'm touching right now?"
 *
 * The desk signal. Reuses work-overlap.ts unchanged — the same fingerprints and
 * the same intersection the digest computes — and differs in exactly two ways:
 * a window of HOURS rather than a week, and liveCollisionPairs() rather than
 * collisionPairs(). The weekly threshold is not touched.
 *
 * ── WHY IT IS SAFE TO NAME FILES ───────────────────────────────────────────
 * SELF-ONLY: the caller must be one side of every pair returned, and what comes
 * back is the INTERSECTION — files the caller themselves edited. You learn that
 * a teammate is also in a file you are already in. You never learn what else
 * they are working on, and a peer's unrelated files are unreachable through
 * this path by construction, not by filtering.
 *
 * That asymmetry is the whole privacy argument, and it is why this needs no new
 * consent tier: it discloses your own file list back to you, annotated.
 */
@Injectable()
export class LiveOverlapService {
  constructor(private readonly ctx: ProjectFileContextService) {}

  async myOverlaps(
    actorId: string,
    projectKey: string,
    windowHours: number | undefined,
    actorRole?: OrgRole,
  ): Promise<{
    projectKey: string;
    projectName: string;
    available: boolean;
    windowHours: number;
    overlaps: LiveOverlap[];
  }> {
    const hours = Math.min(
      MAX_WINDOW_HOURS,
      Math.max(1, Math.floor(Number(windowHours) || DEFAULT_WINDOW_HOURS)),
    );
    const { project, roster, snapshots, workDetail } = await this.ctx.load(
      actorId,
      projectKey,
      actorRole,
    );
    const base = {
      projectKey: project.key,
      projectName: project.name,
      windowHours: hours,
    };
    if (!workDetail) return { ...base, available: false, overlaps: [] };

    const accepted = new Set(
      // Every name this project has been seen under, so a fingerprint minted by
      // an older client under an alias still lands in the same bucket.
      [project.key, ...project.aliases].map((n) => normalizeProjectKey(n)),
    );
    const from = Date.now() - hours * 3600e3;
    const fps = areaFingerprints(snapshots, from).filter((f) =>
      accepted.has(normalizeProjectKey(f.project)),
    );

    const mine = fps.filter((f) => f.memberId === actorId);
    if (!mine.length) {
      recordOverlapServed({ actorId, projectKey: project.key, pairs: [] });
      return { ...base, available: true, overlaps: [] };
    }

    // One-vs-others, never all-pairs: the caller is always one side, so this is
    // O(peers) and cannot surface a pair the caller is not part of.
    const pairs = mine.flatMap((m) =>
      fps.filter((f: AreaFingerprint) => f.memberId !== actorId).map((f) => overlapOf(m, f)),
    );

    const nameable = await this.ctx.nameableFilter(actorId, project.key, roster, actorRole);
    const lastActive = new Map(project.members.map((m) => [m.memberId, m.lastActiveAt]));

    // Change SHAPE for the same window and the same accepted project names, from
    // the SAME snapshots the fingerprints came from. No new read, no new door:
    // whatever `ctx.load` was allowed to return is all this can describe, so a
    // peer whose sessions were filtered out has no shape either.
    const shapeByMember = new Map<string, Map<string, FileShape>>();
    for (const s of uncommittedShapes(snapshots, from)) {
      if (!accepted.has(normalizeProjectKey(s.project))) continue;
      const existing = shapeByMember.get(s.memberId);
      if (existing) for (const [k, v] of s.files) existing.set(k, v);
      else shapeByMember.set(s.memberId, new Map(s.files));
    }

    const out: LiveOverlap[] = [];
    for (const o of liveCollisionPairs(pairs)) {
      if (out.length >= MAX_PAIRS) break;
      const peerId = o.a === actorId ? o.b : o.a;
      if (peerId === actorId) continue;
      if (!nameable(peerId)) continue;
      const sharedFiles = o.sharedFiles.slice(0, MAX_SHARED_FILES);
      // Only the files that are actually shared, and only where a measurement
      // exists. Absent stays absent — inventing a zero would tell the reader the
      // peer had made no changes when the truth is that we do not know.
      const peerShape = shapeByMember.get(peerId);
      const sharedFileShapes = peerShape
        ? sharedFiles.map((p) => peerShape.get(p)).filter((x): x is FileShape => !!x)
        : [];
      const peerName = await this.ctx.displayName(peerId);
      out.push({
        peerId,
        peerName,
        // `peerId === actorId` is filtered above, so anyone reaching here is a
        // different member. The only ambiguity left is whether we can name
        // them: `displayName` falls back to the raw member id, which is not a
        // name and must not be presented as one.
        relation: peerName && peerName !== peerId ? 'other-member' : 'unknown',
        project: project.name,
        projectKey: project.key,
        sharedFiles,
        moreSharedFiles: Math.max(0, o.sharedFiles.length - MAX_SHARED_FILES),
        peerLastActiveAt: lastActive.get(peerId) ?? '',
        ...(sharedFileShapes.length ? { sharedFileShapes } : {}),
      });
    }
    // Busiest collision first — the one most worth a word.
    out.sort((a, b) => b.sharedFiles.length - a.sharedFiles.length);

    // Phase D. Everything handed over is hashed away inside; only counts
    // survive. Instrumented HERE rather than at the controller so the web route
    // and its device twin are measured by one call, and so the pairs are the
    // ones actually returned rather than the ones computed.
    recordOverlapServed({
      actorId,
      projectKey: project.key,
      pairs: out.map((o) => ({
        peerId: o.peerId,
        sharedFiles: o.sharedFiles,
        shapedFiles: o.sharedFileShapes?.length ?? 0,
      })),
    });

    return { ...base, available: true, overlaps: out };
  }
}
