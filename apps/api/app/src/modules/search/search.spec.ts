import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { runInOrg } from '../../common/context/org-context.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { DOC_TYPE } from '../storage/doc-types.js';
import { SearchService } from './search.service.js';

/**
 * A match is not a grant — the search pins. Tokens for EVERYTHING sit in one
 * index; what keeps a hit from leaking is the door re-run per result, and
 * that transcript hits are pointers a reader still has to open through the
 * logged decrypt door.
 */
const ORG = 'org-1';
const inOrg = <T>(fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: ORG, userId: 'me', role: 'member' as OrgRole }, fn);

const PRIOR_KEY = process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY;
process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY = randomBytes(32).toString('base64');
afterAll(() => {
  if (PRIOR_KEY === undefined) delete process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY;
  else process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY = PRIOR_KEY;
});

const msgHit = (pk: string, id: string, text: string, rank = 0.5, extra = {}) => ({
  type: DOC_TYPE.CHAT_MESSAGE,
  pk,
  id,
  rank,
  doc: { id, threadKey: pk, fromId: 'u-2', text, createdAt: '2026-08-12T09:00:00.000Z', ...extra },
});
const chunkHit = (memberId: string, sessionId: string, n: number, rank = 0.5) => ({
  type: DOC_TYPE.ROPE_TRANSCRIPT,
  pk: memberId,
  id: `transcript:${sessionId}:${n}`,
  rank,
  doc: { id: `transcript:${sessionId}:${n}`, sessionId, memberId, chunkIndex: n, enc: {} },
});

describe('search — every hit passes its own door', () => {
  let hits: { type: string }[];
  let repoSearch: jest.Mock;
  let refuse: Set<string>;
  let transcriptSync: boolean;
  let snapshots: Record<
    string,
    {
      sessions: {
        sessionId: string;
        title: string;
        project?: string;
        endedAt?: string;
        private?: boolean;
      }[];
    }
  >;
  let svc: SearchService;

  beforeEach(() => {
    hits = [];
    refuse = new Set();
    transcriptSync = true;
    snapshots = {};
    repoSearch = jest.fn(async (...args: unknown[]) => {
      const types = args[0] as string[];
      return hits.filter((h) => types.includes(h.type));
    });
    const repo = { search: repoSearch };
    const access = {
      assertCanAccess: jest.fn(async (_actor: string, key: string) => {
        if (refuse.has(key)) throw new ForbiddenException();
      }),
    };
    const teams = { listTeammateIds: async () => new Set(['me', 'teammate']) };
    const ropeteam = {
      getMemberSnapshot: jest.fn(async (_actor: string, memberId: string) => {
        const snap = snapshots[memberId];
        if (!snap) throw new ForbiddenException('You can only view people you share a team with');
        return snap;
      }),
    };
    const orgs = { findById: async () => ({ id: ORG, transcriptSync }) };
    svc = new SearchService(
      repo as never,
      access as never,
      teams as never,
      ropeteam as never,
      orgs as never,
    );
  });

  it('serves a message hit only through the thread door', async () => {
    hits = [
      msgHit('channel:org-1:org', 'm1', 'the sync cursor fix'),
      msgHit('dm:a:b', 'm2', 'private words'),
    ];
    refuse.add('dm:a:b');
    const { results } = await inOrg(() => svc.search('me', 'cursor'));
    expect(results.filter((r) => r.kind === 'message')).toHaveLength(1);
    expect(results[0]).toMatchObject({ kind: 'message', threadKey: 'channel:org-1:org' });
    expect(JSON.stringify(results)).not.toContain('private words');
  });

  it('a deleted message is not findable by the words it no longer shows', async () => {
    hits = [msgHit('channel:org-1:org', 'm1', 'gone', 0.5, { deletedAt: '2026-08-12' })];
    const { results } = await inOrg(() => svc.search('me', 'gone'));
    expect(results).toEqual([]);
  });

  it('transcript hits are pointers, deduped per session, only for visible members', async () => {
    snapshots['teammate'] = {
      sessions: [
        {
          sessionId: 's1',
          title: 'fix login',
          project: 'atlas-api',
          endedAt: '2026-08-11T10:00:00.000Z',
        },
      ],
    };
    hits = [
      chunkHit('teammate', 's1', 0, 0.4),
      chunkHit('teammate', 's1', 1, 0.9),
      chunkHit('stranger', 's9', 0, 0.8),
    ];
    const { results } = await inOrg(() => svc.search('me', 'login'));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      kind: 'session',
      memberId: 'teammate',
      sessionId: 's1',
      title: 'fix login',
      rank: 0.9,
    });
    // A pointer, never content: no turn text rides a search result.
    expect(results[0]).not.toHaveProperty('preview');
  });

  it('the transcript query is keyed tokens and the candidate set is actor-scoped', async () => {
    snapshots['teammate'] = { sessions: [{ sessionId: 's1', title: 'fix login' }] };
    hits = [chunkHit('teammate', 's1', 0)];
    await inOrg(() => svc.search('me', 'rotate the key'));
    const transcriptCall = repoSearch.mock.calls.find(
      (c) => (c[0] as string[])[0] === DOC_TYPE.ROPE_TRANSCRIPT,
    )!;
    // No raw word of the query reaches the transcript SQL...
    expect(String(transcriptCall[1])).not.toMatch(/rotate|key/);
    expect(String(transcriptCall[1])).toMatch(/^[0-9a-f]{16}( [0-9a-f]{16})*$/);
    // ...and only visible members' partitions are even candidates.
    expect((transcriptCall[2] as { pkIn?: string[] }).pkIn).toEqual(
      expect.arrayContaining(['me', 'teammate']),
    );
  });

  it('a session the snapshot no longer holds cannot surface from stale tokens', async () => {
    snapshots['teammate'] = { sessions: [] };
    hits = [chunkHit('teammate', 's-forgotten', 0)];
    const { results } = await inOrg(() => svc.search('me', 'anything'));
    expect(results).toEqual([]);
  });

  it('a private-flagged session never surfaces, whatever the index holds', async () => {
    snapshots['teammate'] = {
      sessions: [{ sessionId: 's1', title: 'secret work', private: true }],
    };
    hits = [chunkHit('teammate', 's1', 0)];
    const { results } = await inOrg(() => svc.search('me', 'secret'));
    expect(results).toEqual([]);
  });

  it('the org knob off closes transcript search whatever the index holds', async () => {
    transcriptSync = false;
    snapshots['teammate'] = { sessions: [{ sessionId: 's1', title: 'fix login' }] };
    hits = [chunkHit('teammate', 's1', 0)];
    const { results } = await inOrg(() => svc.search('me', 'login'));
    expect(results).toEqual([]);
  });

  it('a query too short to mean anything searches nothing', async () => {
    const { results } = await inOrg(() => svc.search('me', ' a '));
    expect(results).toEqual([]);
    expect(repoSearch).not.toHaveBeenCalled();
  });
});
