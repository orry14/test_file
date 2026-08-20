import { Logger } from '@nestjs/common';

/**
 * Collab observability — one place, so what gets logged is reviewable.
 *
 * ── WHAT IS NEVER LOGGED ───────────────────────────────────────────────────
 * No transcript text, no decision or PRD prose, no source code, no diffs, no
 * file paths, no credentials, no commit shas. A metric line names the SHAPE of
 * what happened — route, outcome, duration, counts — and never the content,
 * because an observability pipeline is the one place private data leaks without
 * anybody choosing to expose it.
 *
 * Member and project identifiers ARE logged: an operator cannot diagnose "who
 * is being denied" without them, they are already in every request log, and
 * they name nothing about the work itself.
 */
const log = new Logger('Collab');

/** Route latency buckets, in ms. Coarse on purpose — this is a histogram, not a trace. */
const BUCKETS = [50, 100, 250, 500, 1000, 2500, 5000];

interface Sample {
  count: number;
  denied: number;
  failed: number;
  /** Sorted-insert reservoir, capped: p95/p99 without unbounded memory. */
  durations: number[];
}

const MAX_SAMPLES = 2000;
const samples = new Map<string, Sample>();

const sampleFor = (route: string): Sample => {
  let s = samples.get(route);
  if (!s) {
    s = { count: 0, denied: 0, failed: 0, durations: [] };
    samples.set(route, s);
  }
  return s;
};

const percentile = (sorted: number[], p: number): number =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0;

const bucketOf = (ms: number): string => {
  for (const b of BUCKETS) if (ms <= b) return `<=${b}ms`;
  return `>${BUCKETS[BUCKETS.length - 1]}ms`;
};

/**
 * Record one Collab read. `outcome` is the shape of the answer, never its body.
 */
export function recordContextRead(input: {
  route: string;
  actorId: string;
  projectKey: string;
  outcome: 'ok' | 'denied' | 'not_found' | 'unavailable' | 'error';
  durationMs: number;
  /** How many rows came back — a size signal, never the rows. */
  items?: number;
}): void {
  const s = sampleFor(input.route);
  s.count += 1;
  if (input.outcome === 'denied') s.denied += 1;
  if (input.outcome === 'error' || input.outcome === 'unavailable') s.failed += 1;
  if (s.durations.length < MAX_SAMPLES) s.durations.push(input.durationMs);

  const line =
    `route=${input.route} actor=${input.actorId} project=${input.projectKey} ` +
    `outcome=${input.outcome} ms=${Math.round(input.durationMs)} bucket=${bucketOf(input.durationMs)}` +
    (input.items === undefined ? '' : ` items=${input.items}`);

  // A denial is the line an operator actually hunts for — an access model that
  // is wrong shows up here first, as a rise in denials on one project.
  if (input.outcome === 'denied') log.warn(`collab.denied ${line}`);
  else if (input.outcome === 'error' || input.outcome === 'unavailable') {
    log.warn(`collab.failed ${line}`);
  } else log.debug(`collab.read ${line}`);
}

/** Current latency and outcome summary per route — for a periodic heartbeat or a probe. */
export function collabMetricsSnapshot(): Record<
  string,
  { count: number; denied: number; failed: number; p50: number; p95: number; p99: number }
> {
  const out: Record<string, ReturnType<typeof summarize>> = {};
  for (const [route, s] of samples) out[route] = summarize(s);
  return out;
}

function summarize(s: Sample) {
  const sorted = [...s.durations].sort((a, b) => a - b);
  return {
    count: s.count,
    denied: s.denied,
    failed: s.failed,
    p50: Math.round(percentile(sorted, 50)),
    p95: Math.round(percentile(sorted, 95)),
    p99: Math.round(percentile(sorted, 99)),
  };
}

// ── Phase D: is change SHAPE enough, or do people need the code? ──────────
//
// The session-patches decision was DEFER-until-evidence. These counters are that
// evidence, and they are deliberately the cheapest thing that can produce it.
//
// ── WHY NOTHING HERE IDENTIFIES ANYONE ─────────────────────────────────────
// Answering "do the same two people keep colliding on the same file?" needs to
// RECOGNISE a repeat without RECORDING who or what. So the key is a keyed hash
// over (pair, project, file) with a salt minted fresh at process start: it is
// stable long enough to count a repeat, reversible by nobody, and correlatable
// across neither restarts nor deployments. Only counters are ever exposed.

import { createHmac, randomBytes } from 'node:crypto';

/** Fresh per process. Nothing survives a restart, by design. */
const COLLISION_SALT = randomBytes(32);
/** Bounded: a busy org must not turn this into an unbounded map. */
const MAX_TRACKED_COLLISIONS = 5000;
/** How long after seeing an overlap a follow-up read still counts as "acting on it". */
const FOLLOW_UP_WINDOW_MS = 15 * 60_000;

const anon = (...parts: string[]): string =>
  createHmac('sha256', COLLISION_SALT).update(parts.join('\u0000')).digest('hex').slice(0, 16);

interface OverlapCounters {
  /** Reads that returned at least one colliding pair. */
  served: number;
  /** Reads that returned none — the denominator for "how often does this fire?". */
  empty: number;
  pairs: number;
  /** Shared files named, and how many of those carried a change shape. */
  files: number;
  filesWithShape: number;
  /** Distinct collisions seen once, and those seen again later. */
  distinct: number;
  repeated: number;
  /** The worst case seen: how many times one collision recurred. */
  maxRepeats: number;
  /** A reader looked up who knows the file within the window after seeing an overlap. */
  followedUp: number;
}

const overlap: OverlapCounters = {
  served: 0, empty: 0, pairs: 0, files: 0, filesWithShape: 0,
  distinct: 0, repeated: 0, maxRepeats: 0, followedUp: 0,
};

/** hashed collision key → times seen. Values are counts; keys reveal nothing. */
const collisions = new Map<string, number>();
/** hashed (actor, project) → when they last saw an overlap. In memory only. */
const sawOverlapAt = new Map<string, number>();

/**
 * One overlap read, as it was answered.
 *
 * `pairs` carries the peer id and shared paths only so they can be HASHED here;
 * nothing derived from them is stored or logged. The caller passes what it
 * already computed — this adds no read and no new data collection.
 */
export function recordOverlapServed(input: {
  actorId: string;
  projectKey: string;
  pairs: { peerId: string; sharedFiles: string[]; shapedFiles: number }[];
}): void {
  const { actorId, projectKey, pairs } = input;
  if (!pairs.length) {
    overlap.empty += 1;
    return;
  }
  overlap.served += 1;
  overlap.pairs += pairs.length;
  // Remember only that THIS reader saw an overlap in THIS project, hashed.
  if (sawOverlapAt.size < MAX_TRACKED_COLLISIONS) {
    sawOverlapAt.set(anon('saw', actorId, projectKey), Date.now());
  }

  for (const p of pairs) {
    overlap.files += p.sharedFiles.length;
    overlap.filesWithShape += Math.min(p.shapedFiles, p.sharedFiles.length);
    for (const file of p.sharedFiles) {
      // Order-independent, so A-vs-B and B-vs-A are one collision, not two.
      const pair = [actorId, p.peerId].sort().join('|');
      const key = anon('collision', projectKey, pair, file);
      const seen = collisions.get(key);
      if (seen === undefined) {
        if (collisions.size >= MAX_TRACKED_COLLISIONS) continue;
        collisions.set(key, 1);
        overlap.distinct += 1;
      } else {
        collisions.set(key, seen + 1);
        // Counted once per collision, on the transition — not once per sighting,
        // or a single stuck pair would dominate the number.
        if (seen === 1) overlap.repeated += 1;
        overlap.maxRepeats = Math.max(overlap.maxRepeats, seen + 1);
      }
    }
  }
}

/**
 * A reader asked who knows a file shortly after seeing an overlap.
 *
 * The closest thing to a coordination action the product currently offers: it
 * is what someone does when they have decided to go and talk to a person. A low
 * number here beside a high `repeated` is the signal that change shape is NOT
 * enough on its own.
 */
export function recordCoordinationLookup(actorId: string, projectKey: string): void {
  const key = anon('saw', actorId, projectKey);
  const at = sawOverlapAt.get(key);
  if (at === undefined) return;
  if (Date.now() - at <= FOLLOW_UP_WINDOW_MS) overlap.followedUp += 1;
  sawOverlapAt.delete(key);           // counted once per overlap sighting
}

/** The Phase D read-out. Counts only — every input was hashed away. */
export function collabOverlapSnapshot(): OverlapCounters & { shapeCoverage: number } {
  return {
    ...overlap,
    // The precondition for the whole question: if shape is rarely available,
    // "is shape enough?" has not actually been asked yet.
    shapeCoverage: overlap.files ? Math.round((overlap.filesWithShape / overlap.files) * 100) : 0,
  };
}

/**
 * Time one Collab read and record its outcome, whatever happens.
 *
 * Wraps at the CONTROLLER, not inside a service, because that is the only layer
 * that sees a thrown denial as well as a returned one — instrumenting inside
 * would silently miss every ForbiddenException, which is the outcome most worth
 * counting.
 */
export async function measuredRead<T>(
  meta: { route: string; actorId: string; projectKey: string },
  fn: () => Promise<T>,
): Promise<T> {
  const started = Date.now();
  try {
    const result = await fn();
    const items = Array.isArray(result)
      ? result.length
      : countOf(result as Record<string, unknown>);
    recordContextRead({ ...meta, outcome: 'ok', durationMs: Date.now() - started, items });
    return result;
  } catch (err) {
    const status = (err as { status?: number })?.status;
    recordContextRead({
      ...meta,
      outcome: status === 403 ? 'denied' : status === 404 ? 'not_found' : 'error',
      durationMs: Date.now() - started,
    });
    throw err;
  }
}

/** Row count from a result shape, for the size signal. Never inspects content. */
function countOf(result: Record<string, unknown> | null | undefined): number | undefined {
  if (!result || typeof result !== 'object') return undefined;
  for (const key of ['entries', 'commits', 'overlaps', 'people', 'collaborators']) {
    const v = result[key];
    if (Array.isArray(v)) return v.length;
  }
  return undefined;
}

/**
 * A rejected device envelope — the anti-replay `seq` conflict.
 *
 * Counted apart from route outcomes because it means something different: not
 * "this member may not read that", but "this device's requests arrived out of
 * order". A sustained rate here says the desktop's serialized send queue is
 * broken, which would break sync itself, not only Collab.
 */
let seqConflicts = 0;
let seqConflictWindowStart = Date.now();

export function recordSeqConflict(memberId: string, deviceId: string, seq: number): void {
  seqConflicts += 1;
  log.warn(`collab.seq-conflict actor=${memberId} device=${deviceId} seq=${seq}`);
}

/**
 * Thresholds an operator is paged on. Deliberately conservative: a false page
 * trains people to ignore the real one.
 */
export const COLLAB_ALERTS = {
  /** Denials as a share of reads. A working access model denies rarely; a
   *  spike means a grant was lost, a door regressed, or someone is probing. */
  deniedRatio: 0.4,
  /** Below this many reads the ratio is noise, not a signal. */
  minSamples: 20,
  /** Failed reads (server error / unreachable) as a share. */
  failedRatio: 0.1,
  /** p99 ceiling, ms. Context reads are point reads over one project. */
  p99Ms: 2500,
  /** Seq conflicts in a window. The desktop FIFO makes these impossible;
   *  ANY sustained rate means it is broken or bypassed. */
  seqConflicts: 5,
  windowMs: 15 * 60_000,
} as const;

export interface CollabAlert {
  kind: 'denials' | 'failures' | 'latency' | 'seq-conflicts';
  route?: string;
  detail: string;
}

/**
 * Which thresholds are currently breached. Empty is healthy.
 *
 * Reported through the EXISTING terminus health surface rather than a new
 * monitoring system — and on its own endpoint, never readiness: a Collab
 * problem must not pull an instance out of rotation and turn a degraded feature
 * into a total outage.
 */
export function collabAlerts(): CollabAlert[] {
  const out: CollabAlert[] = [];
  const now = Date.now();
  if (now - seqConflictWindowStart > COLLAB_ALERTS.windowMs) {
    seqConflicts = 0;
    seqConflictWindowStart = now;
  }
  if (seqConflicts >= COLLAB_ALERTS.seqConflicts) {
    out.push({
      kind: 'seq-conflicts',
      detail: `${seqConflicts} signed-envelope seq conflicts in the last ${Math.round(
        COLLAB_ALERTS.windowMs / 60_000,
      )}m — the desktop send queue may be broken`,
    });
  }
  for (const [route, s] of samples) {
    if (s.count < COLLAB_ALERTS.minSamples) continue;
    const summary = summarize(s);
    if (s.denied / s.count >= COLLAB_ALERTS.deniedRatio) {
      out.push({
        kind: 'denials',
        route,
        detail: `${s.denied}/${s.count} reads denied — check for a lost grant or a door regression`,
      });
    }
    if (s.failed / s.count >= COLLAB_ALERTS.failedRatio) {
      out.push({ kind: 'failures', route, detail: `${s.failed}/${s.count} reads failed` });
    }
    if (summary.p99 > COLLAB_ALERTS.p99Ms) {
      out.push({
        kind: 'latency',
        route,
        detail: `p99 ${summary.p99}ms exceeds ${COLLAB_ALERTS.p99Ms}ms`,
      });
    }
  }
  return out;
}

/** Test seam — the reservoir is process-global by design. */
export function resetCollabMetrics(): void {
  collisions.clear();
  sawOverlapAt.clear();
  Object.assign(overlap, {
    served: 0, empty: 0, pairs: 0, files: 0, filesWithShape: 0,
    distinct: 0, repeated: 0, maxRepeats: 0, followedUp: 0,
  });
  samples.clear();
  seqConflicts = 0;
  seqConflictWindowStart = Date.now();
}
