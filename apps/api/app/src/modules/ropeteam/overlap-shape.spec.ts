import { describe, expect, it } from '@jest/globals';
import { uncommittedShapes } from './work-overlap.js';
import type { DevSnapshot } from './ropeteam.types.js';

/**
 * The server half of Phase B: turning stored per-file counts into the shape a
 * peer may see beside an overlap.
 *
 * The properties under test are the ones that make this safe to show: counts
 * belong to the file and project they were measured in, absent stays absent,
 * and nothing that is not a number can get through.
 */

const NOW = Date.parse('2026-08-18T12:00:00.000Z');
const FROM = NOW - 24 * 3600e3;

const snap = (id: string, sessions: unknown[]): Pick<DevSnapshot, 'id' | 'sessions'> =>
  ({ id, sessions }) as never;

const session = (project: string, files: unknown[], at = '2026-08-18T11:00:00.000Z') => ({
  sessionId: `s-${project}-${at}`,
  project,
  endedAt: at,
  // Tolerates the deliberately-junk rows a later test feeds in.
  files: {
    edited: (files as ({ path: unknown } | null)[])
      .filter((f) => f && typeof f.path === 'string')
      .map((f) => (f as { path: string }).path),
  },
  uncommitted: { files, added: 0, removed: 0, untracked: 0, at },
});

const lookup = (rows: ReturnType<typeof uncommittedShapes>, member: string, project: string) =>
  rows.find((r) => r.memberId === member && r.project === project)?.files;

describe('uncommittedShapes', () => {
  it('indexes per-file counts for a member in a project', () => {
    const rows = uncommittedShapes(
      [snap('sofia', [session('atlas', [{ path: 'src/auth/oauth.ts', added: 180, removed: 40 }])])],
      FROM,
    );
    const f = lookup(rows, 'sofia', 'atlas')!.get('src/auth/oauth.ts');
    expect(f).toEqual({ path: 'src/auth/oauth.ts', added: 180, removed: 40 });
  });

  it('never confuses the same path between two projects', () => {
    const rows = uncommittedShapes(
      [
        snap('sofia', [
          session('atlas', [{ path: 'src/index.ts', added: 5, removed: 1 }]),
          session('beta', [{ path: 'src/index.ts', added: 900, removed: 900 }]),
        ]),
      ],
      FROM,
    );
    expect(lookup(rows, 'sofia', 'atlas')!.get('src/index.ts')!.added).toBe(5);
    expect(lookup(rows, 'sofia', 'beta')!.get('src/index.ts')!.added).toBe(900);
  });

  it('never confuses counts between two files', () => {
    const rows = uncommittedShapes(
      [
        snap('sofia', [
          session('atlas', [
            { path: 'a.ts', added: 1, removed: 2 },
            { path: 'b.ts', added: 30, removed: 40 },
          ]),
        ]),
      ],
      FROM,
    );
    const files = lookup(rows, 'sofia', 'atlas')!;
    expect(files.get('a.ts')).toEqual({ path: 'a.ts', added: 1, removed: 2 });
    expect(files.get('b.ts')).toEqual({ path: 'b.ts', added: 30, removed: 40 });
  });

  it('never confuses two members', () => {
    const rows = uncommittedShapes(
      [
        snap('sofia', [session('atlas', [{ path: 'a.ts', added: 10, removed: 0 }])]),
        snap('raj', [session('atlas', [{ path: 'a.ts', added: 999, removed: 0 }])]),
      ],
      FROM,
    );
    expect(lookup(rows, 'sofia', 'atlas')!.get('a.ts')!.added).toBe(10);
    expect(lookup(rows, 'raj', 'atlas')!.get('a.ts')!.added).toBe(999);
  });

  it('takes the most recent measurement of a file, not the first seen', () => {
    const rows = uncommittedShapes(
      [
        snap('sofia', [
          session('atlas', [{ path: 'a.ts', added: 1, removed: 0 }], '2026-08-18T09:00:00.000Z'),
          session('atlas', [{ path: 'a.ts', added: 77, removed: 0 }], '2026-08-18T11:30:00.000Z'),
        ]),
      ],
      FROM,
    );
    expect(lookup(rows, 'sofia', 'atlas')!.get('a.ts')!.added).toBe(77);
  });

  it('honours the window at both ends', () => {
    const stale = uncommittedShapes(
      [snap('sofia', [session('atlas', [{ path: 'a.ts', added: 5, removed: 0 }], '2026-08-01T00:00:00.000Z')])],
      FROM,
    );
    expect(stale).toHaveLength(0);

    const future = uncommittedShapes(
      [snap('sofia', [session('atlas', [{ path: 'a.ts', added: 5, removed: 0 }], '2026-08-18T11:00:00.000Z')])],
      FROM,
      Date.parse('2026-08-18T10:00:00.000Z'),
    );
    expect(future).toHaveLength(0);
  });

  it('drops generated churn, so a lockfile never leads', () => {
    const rows = uncommittedShapes(
      [
        snap('sofia', [
          session('atlas', [
            { path: 'pnpm-lock.yaml', added: 5000, removed: 4000 },
            { path: 'dist/app.min.js', added: 900, removed: 0 },
            { path: 'src/real.ts', added: 3, removed: 1 },
          ]),
        ]),
      ],
      FROM,
    );
    expect([...lookup(rows, 'sofia', 'atlas')!.keys()]).toEqual(['src/real.ts']);
  });

  it('a session with no shape contributes nothing — absent is not zero', () => {
    const rows = uncommittedShapes(
      [snap('sofia', [{ sessionId: 's', project: 'atlas', endedAt: '2026-08-18T11:00:00.000Z' }])],
      FROM,
    );
    expect(rows).toHaveLength(0);
  });

  it('non-numeric counts become 0 rather than NaN, and junk rows are skipped', () => {
    const rows = uncommittedShapes(
      [
        snap('sofia', [
          session('atlas', [
            { path: 'a.ts', added: Number.NaN, removed: undefined },
            { path: 42, added: 1, removed: 1 },
            null,
          ]),
        ]),
      ],
      FROM,
    );
    const files = lookup(rows, 'sofia', 'atlas')!;
    expect(files.get('a.ts')).toEqual({ path: 'a.ts', added: 0, removed: 0 });
    expect(files.size).toBe(1);
  });

  it('carries no field beyond path and the two counts', () => {
    const rows = uncommittedShapes(
      [
        snap('sofia', [
          session('atlas', [
            { path: 'a.ts', added: 1, removed: 1, patch: '@@ -1 +1 @@', content: 'secret' },
          ]),
        ]),
      ],
      FROM,
    );
    const f = lookup(rows, 'sofia', 'atlas')!.get('a.ts')!;
    expect(Object.keys(f).sort()).toEqual(['added', 'path', 'removed']);
    expect(JSON.stringify(rows)).not.toContain('@@ -');
    expect(JSON.stringify(rows)).not.toContain('secret');
  });
});
