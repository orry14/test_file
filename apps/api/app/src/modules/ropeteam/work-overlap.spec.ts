import { areaFingerprints, collisionPairs, pairwiseOverlap, stoplisted } from './work-overlap.js';
import type { DevSnapshot } from './ropeteam.types.js';

const FROM = Date.parse('2026-07-27T00:00:00.000Z');

const snap = (
  id: string,
  sessions: { project: string; edited: string[]; read?: string[]; endedAt?: string }[],
): Pick<DevSnapshot, 'id' | 'sessions'> => ({
  id,
  sessions: sessions.map((s, i) => ({
    sessionId: `${id}-${i}`,
    project: s.project,
    startedAt: '2026-07-28T08:00:00.000Z',
    endedAt: s.endedAt ?? '2026-07-28T10:00:00.000Z',
    costUsd: 1,
    private: false,
    files: { edited: s.edited, read: s.read ?? [] },
  })) as DevSnapshot['sessions'],
});

describe('area fingerprints', () => {
  it('one per member per project, edits only, window on LAST activity', () => {
    const fps = areaFingerprints(
      [
        snap('jonas', [
          { project: 'atlas-api', edited: ['outputs/distribution/router.ts'] },
          { project: 'atlas-api', edited: ['outputs/distribution/feed.ts'] },
          { project: 'atlas-api', edited: ['old/work.ts'], endedAt: '2026-07-01T00:00:00.000Z' },
        ]),
      ],
      FROM,
    );
    expect(fps).toHaveLength(1);
    expect(fps[0].files).toEqual([
      'outputs/distribution/feed.ts',
      'outputs/distribution/router.ts',
    ]);
    expect(fps[0].dirs).toEqual(['outputs/distribution']);
  });

  it('a session with reads but no edits produces nothing — reading is not working an area', () => {
    const fps = areaFingerprints(
      [snap('x', [{ project: 'p', edited: [], read: ['src/a.ts'] }])],
      FROM,
    );
    expect(fps).toHaveLength(0);
  });

  it('lockfiles and generated paths never count', () => {
    expect(stoplisted('pnpm-lock.yaml')).toBe(true);
    expect(stoplisted('sub/package-lock.json')).toBe(true);
    expect(stoplisted('dist/index.js')).toBe(true);
    expect(stoplisted('web/node_modules/x/a.js')).toBe(true);
    expect(stoplisted('assets/app.min.js')).toBe(true);
    expect(stoplisted('src/auth/jwt.guard.ts')).toBe(false);
    const fps = areaFingerprints(
      [snap('x', [{ project: 'p', edited: ['pnpm-lock.yaml', 'dist/x.js'] }])],
      FROM,
    );
    expect(fps).toHaveLength(0);
  });
});

describe('pairwise overlap and the collision threshold', () => {
  const fps = (edits: Record<string, string[]>) =>
    areaFingerprints(
      Object.entries(edits).map(([id, files]) =>
        snap(id, [{ project: 'atlas-api', edited: files }]),
      ),
      FROM,
    );

  it('disjoint areas overlap on nothing', () => {
    const o = pairwiseOverlap(
      fps({ jonas: ['outputs/distribution/a.ts'], mara: ['api/split/b.ts'] }),
    );
    expect(o).toHaveLength(1);
    expect(o[0].sharedFiles).toEqual([]);
    expect(collisionPairs(o)).toHaveLength(0);
  });

  it('two shared edited files fire, once per pair, id-sorted', () => {
    const o = pairwiseOverlap(
      fps({
        mara: ['src/a.ts', 'src/b.ts', 'src/own.ts'],
        jonas: ['src/a.ts', 'src/b.ts'],
      }),
    );
    const fired = collisionPairs(o);
    expect(fired).toHaveLength(1);
    expect(fired[0].a).toBe('jonas');
    expect(fired[0].b).toBe('mara');
    expect(fired[0].sharedFiles).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('one shared barrel file with otherwise disjoint areas stays quiet', () => {
    const o = pairwiseOverlap(
      fps({
        jonas: ['src/index.ts', 'src/auth/a.ts'],
        mara: ['src/index.ts', 'src/billing/b.ts'],
      }),
    );
    expect(collisionPairs(o)).toHaveLength(0);
  });

  it('different projects never pair', () => {
    const o = pairwiseOverlap(
      areaFingerprints(
        [
          snap('a', [{ project: 'p1', edited: ['src/x.ts'] }]),
          snap('b', [{ project: 'p2', edited: ['src/x.ts'] }]),
        ],
        FROM,
      ),
    );
    expect(o).toHaveLength(0);
  });
});
