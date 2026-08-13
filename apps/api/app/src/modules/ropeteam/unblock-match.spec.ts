import { describe, expect, it } from '@jest/globals';
import type { TeamDigestItem } from './ropeteam.types.js';
import { matchUnblocks } from './unblock-match.js';

const item = (
  over: Partial<TeamDigestItem> & Pick<TeamDigestItem, 'memberId' | 'status'>,
): TeamDigestItem => ({
  id: over.id ?? `${over.memberId}-${over.status}`,
  title: over.title ?? 'A piece of work',
  project: over.project ?? 'atlas-api',
  status: over.status,
  bullets: over.bullets ?? ['did a thing'],
  rubric: over.rubric ?? {
    complexity: 3,
    impact: 3,
    execution: 4,
    executionLabel: 'solid',
    rationale: 'because',
  },
  evidence: over.evidence ?? { sessionIds: ['s-1'], costUsd: 1, files: 1, commands: 1 },
  blocker: over.blocker,
  memberId: over.memberId,
  memberName: over.memberName ?? `Name of ${over.memberId}`,
});

describe('matchUnblocks', () => {
  it('matches a blocker to a teammate who shipped in the same project', () => {
    const matches = matchUnblocks([
      item({
        memberId: 'u-1',
        status: 'blocked',
        title: 'Redis session store',
        blocker: { text: 'cannot get the redis session store to persist', since: '2026-08-10' },
      }),
      item({
        memberId: 'u-2',
        status: 'shipped',
        title: 'Shipped the redis session persistence layer',
        evidence: { sessionIds: ['ship-1'], costUsd: 4, files: 6, commands: 9 },
      }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      blockedId: 'u-1',
      solverId: 'u-2',
      solverSessionId: 'ship-1',
      project: 'atlas-api',
    });
  });

  it('matches on shared words even across projects', () => {
    const matches = matchUnblocks([
      item({
        memberId: 'u-1',
        status: 'blocked',
        project: 'atlas-web',
        title: 'stuck',
        bullets: ['need the webhook signature verification working'],
        blocker: { text: 'webhook signature verification keeps rejecting', since: '2026-08-10' },
      }),
      item({
        memberId: 'u-2',
        status: 'shipped',
        project: 'atlas-api',
        title: 'Webhook signature verification',
        bullets: ['verified the signature header end to end'],
        evidence: { sessionIds: ['ship-9'], costUsd: 2, files: 3, commands: 4 },
      }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0].project).toBe('atlas-api');
    expect(matches[0].solverId).toBe('u-2');
  });

  it('never matches a member to their own shipped work', () => {
    expect(
      matchUnblocks([
        item({
          memberId: 'u-1',
          status: 'blocked',
          title: 'redis store',
          blocker: { text: 'redis store not persisting', since: '2026-08-10' },
        }),
        item({ memberId: 'u-1', status: 'shipped', title: 'redis store shipped' }),
      ]),
    ).toEqual([]);
  });

  it('does not match on project alone with no textual common ground when projects differ', () => {
    expect(
      matchUnblocks([
        item({
          memberId: 'u-1',
          status: 'blocked',
          project: 'atlas-web',
          title: 'design tokens',
          blocker: { text: 'design tokens not applying', since: '2026-08-10' },
        }),
        item({
          memberId: 'u-2',
          status: 'shipped',
          project: 'atlas-api',
          title: 'database migration runner',
          bullets: ['ran the migrations'],
        }),
      ]),
    ).toEqual([]);
  });

  it('ranks candidate solvers best first, highest impact leading', () => {
    const matches = matchUnblocks([
      item({
        memberId: 'u-1',
        status: 'blocked',
        title: 'auth flow',
        blocker: { text: 'the auth flow refresh token loop', since: '2026-08-10' },
      }),
      item({
        memberId: 'u-2',
        status: 'shipped',
        title: 'auth flow refresh minor',
        rubric: {
          complexity: 2,
          impact: 2,
          execution: 4,
          executionLabel: 'solid',
          rationale: 'x',
        },
        evidence: { sessionIds: ['low'], costUsd: 1, files: 1, commands: 1 },
      }),
      item({
        memberId: 'u-3',
        status: 'shipped',
        title: 'auth flow refresh token rotation',
        rubric: {
          complexity: 5,
          impact: 5,
          execution: 5,
          executionLabel: 'clean solve',
          rationale: 'x',
        },
        evidence: { sessionIds: ['high'], costUsd: 9, files: 9, commands: 9 },
      }),
    ]);
    expect(matches).toHaveLength(2);
    expect(matches[0].solverId).toBe('u-3');
    expect(matches[0].solverSessionId).toBe('high');
    expect(matches[1].solverId).toBe('u-2');
  });

  it('does not treat two unassigned-project items as the same project', () => {
    expect(
      matchUnblocks([
        item({
          memberId: 'u-1',
          status: 'blocked',
          project: 'unassigned',
          title: 'alpha',
          bullets: ['zzzz'],
          blocker: { text: 'wwww qqqq', since: '2026-08-10' },
        }),
        item({
          memberId: 'u-2',
          status: 'shipped',
          project: 'unassigned',
          title: 'beta',
          bullets: ['yyyy'],
        }),
      ]),
    ).toEqual([]);
  });

  it('ignores a shipped item that cites no session — nothing to point at', () => {
    expect(
      matchUnblocks([
        item({
          memberId: 'u-1',
          status: 'blocked',
          title: 'redis store',
          blocker: { text: 'redis store not persisting', since: '2026-08-10' },
        }),
        item({
          memberId: 'u-2',
          status: 'shipped',
          title: 'redis store shipped',
          evidence: { sessionIds: [], costUsd: 1, files: 1, commands: 1 },
        }),
      ]),
    ).toEqual([]);
  });

  it('returns nothing when there is no blocker or nothing shipped', () => {
    expect(
      matchUnblocks([item({ memberId: 'u-2', status: 'shipped', title: 'redis store shipped' })]),
    ).toEqual([]);
    expect(
      matchUnblocks([
        item({
          memberId: 'u-1',
          status: 'blocked',
          title: 'redis',
          blocker: { text: 'redis store not persisting', since: '2026-08-10' },
        }),
      ]),
    ).toEqual([]);
  });
});
