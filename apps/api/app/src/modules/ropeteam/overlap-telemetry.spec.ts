import { afterEach, describe, expect, it } from '@jest/globals';
import {
  collabOverlapSnapshot,
  recordCoordinationLookup,
  recordOverlapServed,
  resetCollabMetrics,
} from './collab-metrics.js';

/**
 * Phase D — the evidence that decides whether session patches are ever built.
 *
 * Two properties matter and they pull against each other: the counters must be
 * good enough to answer "do the same people keep colliding on the same file,
 * and does change shape stop them?", and they must identify nobody. So the
 * tests below check the counting AND check that nothing identifying survives.
 */

afterEach(() => resetCollabMetrics());

const pair = (peerId: string, files: string[], shaped = 0) => ({
  peerId,
  sharedFiles: files,
  shapedFiles: shaped,
});

describe('overlap telemetry', () => {
  it('separates a fired overlap from a quiet one', () => {
    recordOverlapServed({ actorId: 'a', projectKey: 'p', pairs: [] });
    recordOverlapServed({ actorId: 'a', projectKey: 'p', pairs: [pair('b', ['x.ts'])] });
    const s = collabOverlapSnapshot();
    expect(s.empty).toBe(1);
    expect(s.served).toBe(1);
    expect(s.pairs).toBe(1);
  });

  it('counts a repeat only on the transition, so one stuck pair cannot dominate', () => {
    const once = { actorId: 'a', projectKey: 'p', pairs: [pair('b', ['x.ts'])] };
    recordOverlapServed(once);
    expect(collabOverlapSnapshot()).toMatchObject({ distinct: 1, repeated: 0, maxRepeats: 0 });

    recordOverlapServed(once);
    expect(collabOverlapSnapshot()).toMatchObject({ distinct: 1, repeated: 1, maxRepeats: 2 });

    recordOverlapServed(once);
    recordOverlapServed(once);
    const s = collabOverlapSnapshot();
    expect(s.repeated).toBe(1);      // still ONE recurring collision
    expect(s.maxRepeats).toBe(4);    // but we know how badly it recurred
  });

  it('treats A-vs-B and B-vs-A as one collision, not two', () => {
    recordOverlapServed({ actorId: 'alice', projectKey: 'p', pairs: [pair('bob', ['x.ts'])] });
    recordOverlapServed({ actorId: 'bob', projectKey: 'p', pairs: [pair('alice', ['x.ts'])] });
    const s = collabOverlapSnapshot();
    expect(s.distinct).toBe(1);
    expect(s.repeated).toBe(1);
  });

  it('keeps collisions distinct across files and across projects', () => {
    recordOverlapServed({ actorId: 'a', projectKey: 'p1', pairs: [pair('b', ['x.ts', 'y.ts'])] });
    recordOverlapServed({ actorId: 'a', projectKey: 'p2', pairs: [pair('b', ['x.ts'])] });
    const s = collabOverlapSnapshot();
    expect(s.distinct).toBe(3);
    expect(s.repeated).toBe(0);
  });

  it('reports how often a shape was actually available — the precondition', () => {
    recordOverlapServed({ actorId: 'a', projectKey: 'p', pairs: [pair('b', ['x.ts', 'y.ts'], 1)] });
    const s = collabOverlapSnapshot();
    expect(s.files).toBe(2);
    expect(s.filesWithShape).toBe(1);
    expect(s.shapeCoverage).toBe(50);
  });

  it('never counts more shaped files than shared files, whatever it is handed', () => {
    recordOverlapServed({ actorId: 'a', projectKey: 'p', pairs: [pair('b', ['x.ts'], 99)] });
    const s = collabOverlapSnapshot();
    expect(s.filesWithShape).toBeLessThanOrEqual(s.files);
  });

  it('counts a follow-up only for someone who actually saw an overlap', () => {
    recordCoordinationLookup('stranger', 'p');
    expect(collabOverlapSnapshot().followedUp).toBe(0);

    recordOverlapServed({ actorId: 'a', projectKey: 'p', pairs: [pair('b', ['x.ts'])] });
    recordCoordinationLookup('a', 'p');
    expect(collabOverlapSnapshot().followedUp).toBe(1);
  });

  it('counts one follow-up per sighting, not per lookup', () => {
    recordOverlapServed({ actorId: 'a', projectKey: 'p', pairs: [pair('b', ['x.ts'])] });
    recordCoordinationLookup('a', 'p');
    recordCoordinationLookup('a', 'p');
    recordCoordinationLookup('a', 'p');
    expect(collabOverlapSnapshot().followedUp).toBe(1);
  });

  it('does not credit a lookup in a different project', () => {
    recordOverlapServed({ actorId: 'a', projectKey: 'p1', pairs: [pair('b', ['x.ts'])] });
    recordCoordinationLookup('a', 'p2');
    expect(collabOverlapSnapshot().followedUp).toBe(0);
  });

  // ── the privacy property ─────────────────────────────────────────────────

  it('the snapshot is numbers only — no member, project or path survives', () => {
    recordOverlapServed({
      actorId: 'member-secret-1',
      projectKey: 'acme-confidential',
      pairs: [pair('member-secret-2', ['src/auth/oauth.ts'], 1)],
    });
    recordCoordinationLookup('member-secret-1', 'acme-confidential');
    const blob = JSON.stringify(collabOverlapSnapshot());
    for (const leak of ['member-secret-1', 'member-secret-2', 'acme-confidential', 'oauth.ts', 'src/']) {
      expect(blob).not.toContain(leak);
    }
    for (const v of Object.values(collabOverlapSnapshot())) {
      expect(typeof v).toBe('number');
    }
  });

  it('is bounded — a busy org cannot grow the tracker without limit', () => {
    for (let i = 0; i < 6000; i++) {
      recordOverlapServed({ actorId: 'a', projectKey: 'p', pairs: [pair(`peer${i}`, [`f${i}.ts`])] });
    }
    const s = collabOverlapSnapshot();
    expect(s.distinct).toBeLessThanOrEqual(5000);
    expect(s.served).toBe(6000);      // counting never stops, only tracking caps
  });

  it('resets cleanly, so one test cannot leak into the next', () => {
    recordOverlapServed({ actorId: 'a', projectKey: 'p', pairs: [pair('b', ['x.ts'])] });
    resetCollabMetrics();
    expect(collabOverlapSnapshot()).toMatchObject({
      served: 0, empty: 0, pairs: 0, files: 0, distinct: 0, repeated: 0, followedUp: 0,
    });
  });
});
