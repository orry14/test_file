import { describe, expect, it } from '@jest/globals';
import { contributorsForPath, normalizePath, pathMatches } from './path-knowledge.js';
import { normalizeProjectKey } from './project-registry.js';
import type { DevSnapshot, SessionSummary } from './ropeteam.types.js';

/**
 * The deterministic half of who_knows_path. Authorization is exercised through
 * DocService's own door (see doc.service.spec.ts); what is pinned here is the
 * arithmetic and the rules that keep it from lying.
 */

const session = (over: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    sessionId: 's1',
    project: 'alpha',
    startedAt: '2026-08-01T00:00:00.000Z',
    endedAt: '2026-08-01T01:00:00.000Z',
    costUsd: 0,
    private: false,
    files: { edited: [], read: [] },
    ...over,
  }) as SessionSummary;

const snap = (id: string, sessions: SessionSummary[]) =>
  ({ id, sessions }) as Pick<DevSnapshot, 'id' | 'sessions'>;

const ACCEPTED = new Set(['alpha']);
const find = (snapshots: Pick<DevSnapshot, 'id' | 'sessions'>[], path: string) =>
  contributorsForPath(snapshots, ACCEPTED, normalizeProjectKey, path);

describe('path matching', () => {
  it('normalizes separators, leading ./ and case', () => {
    expect(normalizePath('./Src/Auth/OAuth.ts')).toBe('src/auth/oauth.ts');
    expect(normalizePath('src\\auth\\oauth.ts')).toBe('src/auth/oauth.ts');
  });

  it('matches a suffix only on a segment boundary', () => {
    expect(pathMatches('src/auth/oauth.ts', 'auth/oauth.ts')).toBe(true);
    expect(pathMatches('src/auth/oauth.ts', 'oauth.ts')).toBe(true);
    // The bug this exists to prevent: a partial segment must never match.
    expect(pathMatches('src/auth/not-oauth.ts', 'oauth.ts')).toBe(false);
  });
});

describe('contributorsForPath', () => {
  it('ranks by session count, then recency', () => {
    const found = find(
      [
        snap('ada', [
          session({ sessionId: 'a1', files: { edited: ['src/auth/oauth.ts'], read: [] } }),
          session({ sessionId: 'a2', files: { edited: ['src/auth/oauth.ts'], read: [] } }),
        ]),
        snap('bo', [
          session({ sessionId: 'b1', files: { edited: ['src/auth/oauth.ts'], read: [] } }),
        ]),
      ],
      'src/auth/oauth.ts',
    );
    expect(found.map((f) => f.memberId)).toEqual(['ada', 'bo']);
    expect(found[0].sessionCount).toBe(2);
    expect(found[0].sampleSessionIds).toHaveLength(2);
  });

  it('counts EDITS only — reading a file is not knowing it', () => {
    const found = find(
      [snap('ada', [session({ files: { edited: [], read: ['src/auth/oauth.ts'] } })])],
      'src/auth/oauth.ts',
    );
    expect(found).toHaveLength(0);
  });

  it('never counts a private session', () => {
    const found = find(
      [
        snap('ada', [
          session({ private: true, files: { edited: ['src/auth/oauth.ts'], read: [] } }),
        ]),
      ],
      'src/auth/oauth.ts',
    );
    expect(found).toHaveLength(0);
  });

  it('never counts another project’s sessions', () => {
    const found = find(
      [
        snap('ada', [
          session({ project: 'beta', files: { edited: ['src/auth/oauth.ts'], read: [] } }),
        ]),
      ],
      'src/auth/oauth.ts',
    );
    expect(found).toHaveLength(0);
  });

  it('ignores lockfiles and generated paths, both as query and as stored data', () => {
    expect(
      find(
        [snap('ada', [session({ files: { edited: ['pnpm-lock.yaml'], read: [] } })])],
        'pnpm-lock.yaml',
      ),
    ).toHaveLength(0);
    expect(
      find(
        [snap('ada', [session({ files: { edited: ['node_modules/x/index.js'], read: [] } })])],
        'node_modules/x/index.js',
      ),
    ).toHaveLength(0);
  });

  it('an unknown path yields nobody rather than everybody', () => {
    const found = find(
      [snap('ada', [session({ files: { edited: ['src/auth/oauth.ts'], read: [] } })])],
      'src/does/not/exist.ts',
    );
    expect(found).toHaveLength(0);
  });

  it('caps the session ids carried as evidence', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      session({ sessionId: `s${i}`, files: { edited: ['src/auth/oauth.ts'], read: [] } }),
    );
    const found = find([snap('ada', many)], 'src/auth/oauth.ts');
    expect(found[0].sessionCount).toBe(20);
    expect(found[0].sampleSessionIds.length).toBeLessThanOrEqual(3);
  });

  it('returns counts and recency — never a file list', () => {
    const found = find(
      [
        snap('ada', [
          session({
            files: { edited: ['src/auth/oauth.ts', 'src/secret/private-plans.ts'], read: [] },
          }),
        ]),
      ],
      'src/auth/oauth.ts',
    );
    expect(found).toHaveLength(1);
    expect(JSON.stringify(found)).not.toContain('private-plans');
  });
});
