import { beforeEach, describe, expect, it } from '@jest/globals';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgMembership, OrgRole } from '../orgs/orgs.types.js';
import { ReportService } from './report.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { ROPETEAM_EVENTS, type UnblockMatchedEvent } from './ropeteam.events.js';
import type { TeamDigest, TeamDigestItem } from './ropeteam.types.js';

const ORG = 'org-test';

const member = (userId: string, over: Partial<OrgMembership> = {}): OrgMembership => ({
  id: `${ORG}:${userId}`,
  orgId: ORG,
  userId,
  email: `${userId}@x.io`,
  role: 'member' as OrgRole,
  status: 'active',
  joinedAt: '2026-01-01T00:00:00.000Z',
  tokenVersion: 0,
  ...over,
});

const blockedItem: TeamDigestItem = {
  id: 'b',
  title: 'Redis session store',
  project: 'atlas-api',
  status: 'blocked',
  bullets: ['redis store not persisting'],
  rubric: {
    complexity: 3,
    impact: 3,
    execution: 2,
    executionLabel: 'still churning',
    rationale: 'x',
  },
  evidence: { sessionIds: ['bs-1'], costUsd: 1, files: 1, commands: 1 },
  blocker: { text: 'cannot get the redis session store to persist', since: '2026-08-10' },
  memberId: 'u-1',
  memberName: 'Name of u-1',
};

const shippedItem: TeamDigestItem = {
  id: 's',
  title: 'Shipped redis session persistence',
  project: 'atlas-api',
  status: 'shipped',
  bullets: ['persisted the redis session store end to end'],
  rubric: { complexity: 4, impact: 4, execution: 5, executionLabel: 'clean solve', rationale: 'x' },
  evidence: { sessionIds: ['ss-9'], costUsd: 4, files: 6, commands: 9 },
  memberId: 'u-2',
  memberName: 'Name of u-2',
};

const shippedItem2: TeamDigestItem = {
  id: 's2',
  title: 'Shipped redis session store cache',
  project: 'atlas-api',
  status: 'shipped',
  bullets: ['persisted redis session store'],
  rubric: { complexity: 3, impact: 3, execution: 4, executionLabel: 'solid', rationale: 'x' },
  evidence: { sessionIds: ['ss-3'], costUsd: 2, files: 3, commands: 4 },
  memberId: 'u-3',
  memberName: 'Name of u-3',
};

const digestOf = (items: TeamDigestItem[]): TeamDigest =>
  ({ id: 'w', orgId: ORG, windowFrom: '2026-08-10T00:00:00.000Z', items }) as unknown as TeamDigest;

describe('surfaceUnblocks — the report-side gate', () => {
  let repo: RopeteamRepository;
  let memberships: MembershipsRepository;
  let events: EventEmitter2;
  let captured: UnblockMatchedEvent[];
  let teammates: Map<string, Set<string>>;
  let service: ReportService;

  const run = () =>
    (service as unknown as { surfaceUnblocks(d: TeamDigest): Promise<void> }).surfaceUnblocks(
      digestOf([blockedItem, shippedItem]),
    );

  beforeEach(async () => {
    repo = new RopeteamRepository();
    memberships = new MembershipsRepository();
    events = new EventEmitter2();
    captured = [];
    events.on(ROPETEAM_EVENTS.UNBLOCK_MATCHED, (e: UnblockMatchedEvent) => captured.push(e));
    teammates = new Map([['u-1', new Set(['u-2'])]]);
    const teams = { listTeammateIds: async (id: string) => teammates.get(id) ?? new Set<string>() };
    service = new ReportService(
      {} as never,
      repo,
      {} as never,
      teams as never,
      {} as never,
      events,
      {} as never,
      {} as never,
      memberships,
    );
    await memberships.create(member('u-1'));
    await memberships.create(member('u-2'));
  });

  it('emits and audits when the stuck member may see the solver', async () => {
    await run();
    expect(captured).toHaveLength(1);
    expect(captured[0].matches).toEqual([
      {
        blockedId: 'u-1',
        solverId: 'u-2',
        solverTitle: 'Shipped redis session persistence',
        project: 'atlas-api',
      },
    ]);
    const audit = await repo.listTranscriptAccessForMember('u-2');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ viewerId: 'u-1', sessionId: 'ss-9', kind: 'unblock' });
  });

  it('skips the match when the solver opted out', async () => {
    await memberships.update(`${ORG}:u-2`, { stuckMatchOptOut: true });
    await run();
    expect(captured).toEqual([]);
    expect(await repo.listTranscriptAccessForMember('u-2')).toEqual([]);
  });

  it('skips the match when the blocked member opted out', async () => {
    await memberships.update(`${ORG}:u-1`, { stuckMatchOptOut: true });
    await run();
    expect(captured).toEqual([]);
    expect(await repo.listTranscriptAccessForMember('u-2')).toEqual([]);
  });

  it('falls back to the next visible solver when the top one opted out', async () => {
    await memberships.create(member('u-3'));
    await memberships.update(`${ORG}:u-2`, { stuckMatchOptOut: true });
    teammates.set('u-1', new Set(['u-2', 'u-3']));
    await (service as unknown as { surfaceUnblocks(d: TeamDigest): Promise<void> }).surfaceUnblocks(
      digestOf([blockedItem, shippedItem, shippedItem2]),
    );
    expect(captured).toHaveLength(1);
    expect(captured[0].matches).toEqual([
      {
        blockedId: 'u-1',
        solverId: 'u-3',
        solverTitle: 'Shipped redis session store cache',
        project: 'atlas-api',
      },
    ]);
    const audit = await repo.listTranscriptAccessForMember('u-3');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ viewerId: 'u-1', sessionId: 'ss-3', kind: 'unblock' });
  });

  it('honors opt-out even for a deactivated solver', async () => {
    await memberships.update(`${ORG}:u-2`, { status: 'deactivated', stuckMatchOptOut: true });
    await run();
    expect(captured).toEqual([]);
    expect(await repo.listTranscriptAccessForMember('u-2')).toEqual([]);
  });

  it('skips when the blocked member cannot see the solver', async () => {
    teammates.set('u-1', new Set());
    await run();
    expect(captured).toEqual([]);
    expect(await repo.listTranscriptAccessForMember('u-2')).toEqual([]);
  });

  it('audits idempotently — a regenerated digest re-stamps, never piles up', async () => {
    await run();
    await run();
    expect(await repo.listTranscriptAccessForMember('u-2')).toHaveLength(1);
  });
});
