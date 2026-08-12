import { describe, expect, it } from '@jest/globals';
import type { DevSnapshot } from './ropeteam.types.js';
import {
  buildInsights,
  computeClearTime,
  computeScopingReference,
  detectCollision,
  detectCoverageGap,
  detectFragmentation,
  detectKnowledgeSpread,
  detectRamping,
  detectRepeatBlockers,
  buildOnePager,
  computeDeltas,
  detectAgingBlockers,
  detectConcentrationRisk,
  detectModelFit,
  detectSystemicChurn,
  detectUnacknowledgedWins,
  detectZombieItems,
} from './insights.js';
import type { RubricScore, TeamDigest, TeamDigestItem } from './ropeteam.types.js';

const NOW = Date.parse('2026-07-28T12:00:00.000Z');
const hoursAgo = (h: number): string => new Date(NOW - h * 3600_000).toISOString();
const daysAgo = (d: number): string => new Date(NOW - d * 86400_000).toISOString();

function item(over: Partial<TeamDigestItem> = {}): TeamDigestItem {
  return {
    id: 'i1',
    memberId: 'abhi',
    memberName: 'Abhi',
    title: 'Some work',
    project: 'api',
    status: 'in_progress',
    bullets: [],
    rubric: {
      complexity: 3 as RubricScore,
      impact: 3 as RubricScore,
      execution: 4 as RubricScore,
      executionLabel: 'solid',
      rationale: 'because',
    },
    evidence: { sessionIds: [], costUsd: 0, files: 0, commands: 0 },
    ...over,
  };
}

function digest(over: Partial<TeamDigest> = {}): TeamDigest {
  return {
    id: 'w',
    orgId: 'org',
    windowFrom: '2026-07-27T00:00:00.000Z',
    windowTo: '2026-07-28T12:00:00.000Z',
    windowLabel: 'This Week',
    headline: 'A week happened',
    needs: [],
    items: [],
    spendByImpact: { high: 0, medium: 0, low: 0, churn: 0 },
    projects: [],
    coveredMemberIds: [],
    model: 'test',
    source: 'device',
    generatedByUserId: 'edo',
    createdAt: '2026-07-28T06:00:00.000Z',
    ...over,
  };
}

describe('insights — aging blockers', () => {
  it('ignores a blocker younger than the escalation threshold', () => {
    const found = detectAgingBlockers(
      [item({ status: 'blocked', blocker: { text: 'x', since: hoursAgo(4) } })],
      NOW,
    );
    expect(found).toHaveLength(0);
  });

  it('raises one past a day, carrying the member’s own words', () => {
    const found = detectAgingBlockers(
      [
        item({
          status: 'blocked',
          title: 'OTP fix',
          blocker: { text: 'staging SMS quota exhausted', since: hoursAgo(26) },
        }),
      ],
      NOW,
    );
    expect(found).toHaveLength(1);
    expect(found[0].title).toContain('26h');
    expect(found[0].detail).toBe('staging SMS quota exhausted');
  });

  it('escalates severity once it has been left for days', () => {
    const found = detectAgingBlockers(
      [item({ status: 'blocked', blocker: { text: 'x', since: hoursAgo(80) } })],
      NOW,
    );
    expect(found[0].severity).toBe('high');
  });

  it('uses the suggested action when the report supplied one', () => {
    const found = detectAgingBlockers(
      [
        item({
          status: 'blocked',
          blocker: { text: 'x', since: hoursAgo(30), suggestedAction: 'approve the quota bump' },
        }),
      ],
      NOW,
    );
    expect(found[0].action).toBe('approve the quota bump');
  });
});

describe('insights — quiet risk (the silent stall)', () => {
  const lastSeen = (id: string, iso: string) => new Map([[id, iso]]);

  it('finds an important item whose sessions stopped a week ago', () => {
    const found = detectZombieItems(
      [
        item({
          title: 'Payments migration',
          status: 'in_progress',
          rubric: { ...item().rubric, impact: 5 as RubricScore },
          evidence: { sessionIds: ['s1'], costUsd: 10, files: 1, commands: 0 },
        }),
      ],
      lastSeen('s1', daysAgo(9)),
      NOW,
    );
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('high');
    expect(found[0].title).toContain('quiet 9 days');
  });

  it('leaves recently-touched work alone', () => {
    const found = detectZombieItems(
      [
        item({
          rubric: { ...item().rubric, impact: 5 as RubricScore },
          evidence: { sessionIds: ['s1'], costUsd: 10, files: 1, commands: 0 },
        }),
      ],
      lastSeen('s1', daysAgo(1)),
      NOW,
    );
    expect(found).toHaveLength(0);
  });

  it('ignores shipped work — finished things are allowed to be quiet', () => {
    const found = detectZombieItems(
      [
        item({
          status: 'shipped',
          rubric: { ...item().rubric, impact: 5 as RubricScore },
          evidence: { sessionIds: ['s1'], costUsd: 10, files: 1, commands: 0 },
        }),
      ],
      lastSeen('s1', daysAgo(30)),
      NOW,
    );
    expect(found).toHaveLength(0);
  });

  it('ignores low-impact work — not everything quiet is a problem', () => {
    const found = detectZombieItems(
      [
        item({
          rubric: { ...item().rubric, impact: 1 as RubricScore },
          evidence: { sessionIds: ['s1'], costUsd: 10, files: 1, commands: 0 },
        }),
      ],
      lastSeen('s1', daysAgo(30)),
      NOW,
    );
    expect(found).toHaveLength(0);
  });
});

describe('insights — systemic churn', () => {
  const churnItem = (memberId: string) =>
    item({
      memberId,
      memberName: memberId,
      rubric: {
        ...item().rubric,
        complexity: 1 as RubricScore,
        execution: 2 as RubricScore,
        executionLabel: 'still churning',
      },
    });

  it('stays silent for one or two people — that is just people', () => {
    expect(detectSystemicChurn([churnItem('a'), churnItem('b')])).toHaveLength(0);
  });

  it('fires once three people struggle with simple work at the same time', () => {
    const found = detectSystemicChurn([churnItem('a'), churnItem('b'), churnItem('c')]);
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('high');
    expect(found[0].action).toMatch(/shared setup/i);
  });

  it('does not fire when the churn is on genuinely hard work', () => {
    const hard = (m: string) =>
      item({
        memberId: m,
        rubric: { ...item().rubric, complexity: 5 as RubricScore, execution: 2 as RubricScore },
      });
    expect(detectSystemicChurn([hard('a'), hard('b'), hard('c')])).toHaveLength(0);
  });
});

describe('insights — collision (deterministic, from Tier-1½ overlap)', () => {
  const names = new Map([
    ['jonas', 'Jonas'],
    ['mara', 'Mara'],
  ]);
  const overlap = (sharedFiles: string[], sharedDirs: string[] = []) => ({
    project: 'atlas-api',
    a: 'jonas',
    b: 'mara',
    sharedFiles,
    sharedDirs,
  });

  it('fires on two shared edited files, naming both people and the files', () => {
    const found = detectCollision([overlap(['src/a.ts', 'src/b.ts'])], names);
    expect(found).toHaveLength(1);
    expect(found[0].kind).toBe('collision');
    expect(found[0].key).toBe('collision:atlas-api:jonas:mara');
    expect(found[0].title).toContain('Jonas');
    expect(found[0].title).toContain('Mara');
    expect(found[0].detail).toContain('src/a.ts');
    expect(found[0].memberIds).toEqual(['jonas', 'mara']);
  });

  it('stays silent on disjoint areas — complementary work is not a finding', () => {
    expect(detectCollision([overlap([])], names)).toHaveLength(0);
  });

  it('one shared file needs directory corroboration', () => {
    expect(detectCollision([overlap(['src/index.ts'], [])], names)).toHaveLength(0);
    expect(
      detectCollision([overlap(['src/auth/jwt.ts'], ['src/auth', 'src/session'])], names),
    ).toHaveLength(1);
  });

  it('the key is stable per pair and project, so handled sticks', () => {
    const a = detectCollision([overlap(['x.ts', 'y.ts'])], names)[0];
    const b = detectCollision([overlap(['x.ts', 'z.ts'])], names)[0];
    expect(a.key).toBe(b.key);
  });
});

describe('insights — concentration risk', () => {
  it('flags an expensive project with a single contributor', () => {
    const found = detectConcentrationRisk(
      digest({
        items: [item({ memberId: 'rajeesh', memberName: 'Rajeesh' })],
        projects: [
          {
            name: 'payments',
            costUsd: 640,
            memberIds: ['rajeesh'],
            shipped: 2,
            trend: 'converging',
          },
        ],
      }),
    );
    expect(found).toHaveLength(1);
    expect(found[0].title).toContain('Rajeesh');
  });

  it('ignores a cheap solo project — not every solo effort is a risk', () => {
    const found = detectConcentrationRisk(
      digest({
        projects: [{ name: 'tiny', costUsd: 12, memberIds: ['abhi'], shipped: 1, trend: 'steady' }],
      }),
    );
    expect(found).toHaveLength(0);
  });

  it('stays quiet when someone with no report has sessions on that project', () => {
    // The real failure: two thirds of the roster had not synced, so
    // digest.projects saw one contributor and the card told a manager
    // "Sharon is the only one on learn-api — if they step away, it stops"
    // while a colleague had been working on it the whole time.
    const snaps = [
      {
        id: 'sharon',
        sessions: [{ sessionId: 's1', project: 'learn-api' }],
      },
      {
        id: 'sananth',
        sessions: [{ sessionId: 's2', project: 'learn-api' }],
      },
    ] as unknown as DevSnapshot[];
    const found = detectConcentrationRisk(
      digest({
        items: [item({ memberId: 'sharon', memberName: 'Sharon' })],
        projects: [
          {
            name: 'learn-api',
            costUsd: 640,
            memberIds: ['sharon'],
            shipped: 1,
            trend: 'converging',
          },
        ],
      }),
      snaps,
    );
    expect(found).toHaveLength(0);
  });

  it("stays quiet when the project entity's roster knows a second member", () => {
    // The roster is alias-aware where the snapshot scan is not: an old
    // client's "api" sessions land on the ropeteam-api roster through the
    // alias, so the finding is suppressed even before stored rows heal.
    const projects = [
      {
        id: 'api',
        key: 'ropeteam-api',
        name: 'ropeteam-api',
        aliases: ['api'],
        members: [
          { memberId: 'abhi', lastActiveAt: '2026-08-10T10:00:00.000Z' },
          { memberId: 'danie', lastActiveAt: '2026-08-11T10:00:00.000Z' },
        ],
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-11T10:00:00.000Z',
      },
    ];
    const found = detectConcentrationRisk(
      digest({
        items: [item({ memberId: 'abhi', memberName: 'Abhi' })],
        projects: [
          {
            name: 'ropeteam-api',
            costUsd: 900,
            memberIds: ['abhi'],
            shipped: 1,
            trend: 'converging',
          },
        ],
      }),
      [],
      projects,
    );
    expect(found).toHaveLength(0);
  });

  it('still flags a project genuinely nobody else has touched', () => {
    const snaps = [
      { id: 'abhi', sessions: [{ sessionId: 's1', project: 'ropeteam-api' }] },
      { id: 'other', sessions: [{ sessionId: 's2', project: 'something-else' }] },
    ] as unknown as DevSnapshot[];
    const found = detectConcentrationRisk(
      digest({
        items: [item({ memberId: 'abhi', memberName: 'Abhi' })],
        projects: [
          {
            name: 'ropeteam-api',
            costUsd: 900,
            memberIds: ['abhi'],
            shipped: 1,
            trend: 'converging',
          },
        ],
      }),
      snaps,
    );
    expect(found).toHaveLength(1);
    expect(found[0].title).toContain('Abhi');
  });

  it('matches the project regardless of case or padding', () => {
    const snaps = [
      { id: 'sharon', sessions: [{ sessionId: 's1', project: ' Learn-API ' }] },
      { id: 'sananth', sessions: [{ sessionId: 's2', project: 'learn-api' }] },
    ] as unknown as DevSnapshot[];
    const found = detectConcentrationRisk(
      digest({
        items: [item({ memberId: 'sharon', memberName: 'Sharon' })],
        projects: [
          {
            name: 'learn-api',
            costUsd: 640,
            memberIds: ['sharon'],
            shipped: 1,
            trend: 'converging',
          },
        ],
      }),
      snaps,
    );
    expect(found).toHaveLength(0);
  });

  it('ignores a project several people are on', () => {
    const found = detectConcentrationRisk(
      digest({
        projects: [
          { name: 'api', costUsd: 900, memberIds: ['a', 'b'], shipped: 3, trend: 'converging' },
        ],
      }),
    );
    expect(found).toHaveLength(0);
  });
});

describe('insights — unacknowledged wins', () => {
  const win = item({
    status: 'shipped',
    title: 'Tenant scoping',
    rubric: { ...item().rubric, complexity: 5 as RubricScore, execution: 5 as RubricScore },
  });

  it('surfaces hard work that shipped', () => {
    expect(detectUnacknowledgedWins([win], new Set())).toHaveLength(1);
  });

  it('stops suggesting it once the manager has acknowledged it', () => {
    expect(detectUnacknowledgedWins([win], new Set(['abhi:Tenant scoping']))).toHaveLength(0);
  });

  it('does not celebrate easy work', () => {
    const easy = item({
      status: 'shipped',
      rubric: { ...item().rubric, complexity: 1 as RubricScore },
    });
    expect(detectUnacknowledgedWins([easy], new Set())).toHaveLength(0);
  });
});

describe('insights — model fit', () => {
  it('flags premium spend concentrated on trivial work', () => {
    const found = detectModelFit([
      item({
        rubric: { ...item().rubric, complexity: 1 as RubricScore },
        evidence: { sessionIds: [], costUsd: 300, files: 0, commands: 0 },
      }),
      item({
        rubric: { ...item().rubric, complexity: 5 as RubricScore },
        evidence: { sessionIds: [], costUsd: 400, files: 0, commands: 0 },
      }),
    ]);
    expect(found).toHaveLength(1);
    // Effort share, not a dollar figure: insight text is generated server-side
    // and rendered as a string, so a cost setting on the client cannot strip it.
    expect(found[0].title).toContain('43%');
    expect(found[0].title).not.toContain('$');
  });

  it('stays quiet when trivial work is a small share of spend', () => {
    const found = detectModelFit([
      item({
        rubric: { ...item().rubric, complexity: 1 as RubricScore },
        evidence: { sessionIds: [], costUsd: 20, files: 0, commands: 0 },
      }),
      item({
        rubric: { ...item().rubric, complexity: 5 as RubricScore },
        evidence: { sessionIds: [], costUsd: 900, files: 0, commands: 0 },
      }),
    ]);
    expect(found).toHaveLength(0);
  });
});

describe('insights — deltas', () => {
  it('reports no comparison when there is no prior window', () => {
    const d = computeDeltas(digest({ items: [item({ status: 'shipped' })] }), null);
    expect(d.hasPrevious).toBe(false);
    expect(d.shipped).toBe(1);
    expect(d.shippedPrev).toBeUndefined();
  });

  it('compares against the previous window when one exists', () => {
    const prev = digest({
      items: [item({ status: 'shipped' }), item({ status: 'shipped' })],
      spendByImpact: { high: 500, medium: 0, low: 0, churn: 0 },
    });
    const cur = digest({
      items: [item({ status: 'shipped' })],
      spendByImpact: { high: 300, medium: 0, low: 0, churn: 100 },
    });
    const d = computeDeltas(cur, prev);
    expect(d).toMatchObject({
      hasPrevious: true,
      shipped: 1,
      shippedPrev: 2,
      spend: 400,
      spendPrev: 500,
      churnSpend: 100,
      churnSpendPrev: 0,
    });
  });
});

describe('insights — the all-clear', () => {
  it('is true when nothing needs the manager', () => {
    const out = buildInsights({
      digest: digest({ items: [item({ status: 'shipped' })] }),
      previous: null,
      reports: [],
      snapshots: [],
      acknowledged: new Set(),
      now: NOW,
    });
    expect(out.allClear).toBe(true);
    expect(out.insights).toHaveLength(0);
  });

  it('stays true when the only finding is a win to acknowledge', () => {
    const out = buildInsights({
      digest: digest({
        items: [
          item({
            status: 'shipped',
            rubric: { ...item().rubric, complexity: 5 as RubricScore, execution: 5 as RubricScore },
          }),
        ],
      }),
      previous: null,
      reports: [],
      snapshots: [],
      acknowledged: new Set(),
      now: NOW,
    });
    expect(out.insights).toHaveLength(1);
    expect(out.allClear).toBe(true);
  });

  it('is false the moment something real needs attention', () => {
    const out = buildInsights({
      digest: digest({
        items: [item({ status: 'blocked', blocker: { text: 'x', since: hoursAgo(30) } })],
      }),
      previous: null,
      reports: [],
      snapshots: [],
      acknowledged: new Set(),
      now: NOW,
    });
    expect(out.allClear).toBe(false);
  });

  it('ranks a blocker above a cost observation regardless of detector order', () => {
    const out = buildInsights({
      digest: digest({
        items: [
          item({
            rubric: { ...item().rubric, complexity: 1 as RubricScore },
            evidence: { sessionIds: [], costUsd: 400, files: 0, commands: 0 },
          }),
          item({ status: 'blocked', blocker: { text: 'x', since: hoursAgo(30) } }),
        ],
      }),
      previous: null,
      reports: [],
      snapshots: [],
      acknowledged: new Set(),
      now: NOW,
    });
    expect(out.insights[0].kind).toBe('aging-blocker');
  });
});

describe('insights — the one-pager', () => {
  it('writes a forwardable update with movement and what shipped', () => {
    const cur = digest({
      headline: 'A shipping week.',
      items: [
        item({
          status: 'shipped',
          title: 'Tenant scoping',
          memberName: 'Rajeesh',
          rubric: { ...item().rubric, impact: 5 as RubricScore, rationale: 'cross-cutting change' },
        }),
      ],
      spendByImpact: { high: 300, medium: 0, low: 0, churn: 0 },
      projects: [
        { name: 'api', costUsd: 300, memberIds: ['rajeesh'], shipped: 1, trend: 'converging' },
      ],
      coveredMemberIds: ['rajeesh'],
    });
    const prev = digest({ items: [], spendByImpact: { high: 100, medium: 0, low: 0, churn: 0 } });
    const md = buildOnePager(
      cur,
      buildInsights({
        digest: cur,
        previous: prev,
        reports: [],
        snapshots: [],
        acknowledged: new Set(),
        now: NOW,
      }),
    );

    expect(md).toContain('# Team update — This Week');
    expect(md).toContain('A shipping week.');
    expect(md).toContain('**1 items shipped** (+1 vs last)');
    expect(md).toContain('**Tenant scoping** (api) — Rajeesh. cross-cutting change');
    expect(md).toContain('Scores describe the work, not the people');
  });
});

describe('insights — fragmentation (pointed at the manager)', () => {
  const on = (memberId: string, project: string) =>
    item({ memberId, memberName: memberId, project });

  it('stays quiet for someone focused on one or two things', () => {
    expect(detectFragmentation([on('a', 'api'), on('a', 'ui')])).toHaveLength(0);
  });

  it('flags someone pulled across three projects', () => {
    const found = detectFragmentation([on('a', 'api'), on('a', 'ui'), on('a', 'wordambush')]);
    expect(found).toHaveLength(1);
    expect(found[0].action).toMatch(/off their plate/i);
  });

  it('escalates past four', () => {
    const found = detectFragmentation([
      on('a', 'api'),
      on('a', 'ui'),
      on('a', 'w'),
      on('a', 'atlas'),
    ]);
    expect(found[0].severity).toBe('high');
  });
});

describe('insights — coverage gap', () => {
  const nameOf = new Map([
    ['a', 'Ann'],
    ['b', 'Bo'],
    ['c', 'Cy'],
  ]);

  it('says nothing when everyone is covered', () => {
    const d = digest({ coveredMemberIds: ['a', 'b'] });
    expect(detectCoverageGap(d, ['a', 'b'], nameOf)).toHaveLength(0);
  });

  it('names who is missing so a partial picture is never read as the whole one', () => {
    const d = digest({ coveredMemberIds: ['a'] });
    const found = detectCoverageGap(d, ['a', 'b', 'c'], nameOf);
    expect(found).toHaveLength(1);
    expect(found[0].title).toContain('2 of 3');
    expect(found[0].detail).toContain('Bo');
    expect(found[0].severity).toBe('high');
  });
});

describe('insights — repeat blockers', () => {
  const blocked = (text: string) =>
    item({ status: 'blocked', title: 'T', blocker: { text, since: hoursAgo(5) } });

  it('needs a previous window to compare against', () => {
    expect(detectRepeatBlockers([blocked('staging sms quota exhausted')], null)).toHaveLength(0);
  });

  it('fires when the same blocker comes back', () => {
    const found = detectRepeatBlockers(
      [blocked('staging SMS quota exhausted again')],
      [blocked('staging sms quota exhausted')],
    );
    expect(found).toHaveLength(1);
    expect(found[0].action).toMatch(/underlying cause/i);
  });

  it('does not fire for a different blocker', () => {
    const found = detectRepeatBlockers(
      [blocked('waiting on design review feedback')],
      [blocked('staging sms quota exhausted')],
    );
    expect(found).toHaveLength(0);
  });
});

describe('insights — knowledge spread (a positive signal)', () => {
  it('notices someone doing real work in an area new to them', () => {
    const prev = [
      item({ memberId: 'a', memberName: 'Ann', project: 'payments' }),
      item({ memberId: 'b', memberName: 'Bo', project: 'api' }),
    ];
    const cur = [
      item({
        memberId: 'b',
        memberName: 'Bo',
        project: 'payments',
        title: 'Refund flow',
        rubric: { ...item().rubric, complexity: 4 as RubricScore },
      }),
    ];
    const found = detectKnowledgeSpread(cur, prev);
    expect(found).toHaveLength(1);
    expect(found[0].title).toContain('Bo');
    expect(found[0].title).toContain('payments');
  });

  it('ignores trivial work in a new area — that is not learning it', () => {
    const prev = [item({ memberId: 'a', project: 'payments' })];
    const cur = [
      item({
        memberId: 'b',
        project: 'payments',
        rubric: { ...item().rubric, complexity: 1 as RubricScore },
      }),
    ];
    expect(detectKnowledgeSpread(cur, prev)).toHaveLength(0);
  });
});

describe('insights — ramping', () => {
  const snap = (id: string, firstSession: string) =>
    ({
      id,
      name: id,
      sessions: [{ sessionId: 's', startedAt: firstSession }],
    }) as never;

  it('flags someone only days into being tracked', () => {
    const found = detectRamping([], [snap('new', daysAgo(5))], NOW);
    expect(found).toHaveLength(1);
    expect(found[0].detail).toMatch(/ramp, not a baseline/i);
  });

  it('leaves a settled member alone', () => {
    expect(detectRamping([], [snap('old', daysAgo(120))], NOW)).toHaveLength(0);
  });
});

describe('insights — handled state', () => {
  const blockedDigest = digest({
    items: [
      item({ status: 'blocked', title: 'OTP fix', blocker: { text: 'x', since: hoursAgo(30) } }),
    ],
  });

  it('raises the finding by default', () => {
    const out = buildInsights({
      digest: blockedDigest,
      previous: null,
      reports: [],
      snapshots: [],
      acknowledged: new Set(),
      now: NOW,
    });
    expect(out.insights).toHaveLength(1);
  });

  it('stops raising it once the manager marks it handled', () => {
    const out = buildInsights({
      digest: blockedDigest,
      previous: null,
      reports: [],
      snapshots: [],
      acknowledged: new Set(),
      handled: new Set(['aging-blocker:abhi:OTP fix']),
      now: NOW,
    });
    expect(out.insights).toHaveLength(0);
    expect(out.allClear).toBe(true);
  });
});

describe('insights — the all-clear tolerates good news', () => {
  it('stays clear when the only findings are positive or contextual', () => {
    const prev = digest({ items: [item({ memberId: 'a', project: 'payments' })] });
    const cur = digest({
      items: [
        item({
          memberId: 'b',
          memberName: 'Bo',
          project: 'payments',
          rubric: { ...item().rubric, complexity: 4 as RubricScore },
        }),
      ],
    });
    const out = buildInsights({
      digest: cur,
      previous: prev,
      reports: [],
      snapshots: [],
      acknowledged: new Set(),
      now: NOW,
    });
    expect(out.insights.some((i) => i.kind === 'knowledge-spread')).toBe(true);
    expect(out.allClear).toBe(true);
  });
});

describe("insights — blocker clear time (the manager's own metric)", () => {
  const cleared = (sinceHours: number, handledHoursAgo: number) => ({
    blockerSince: new Date(NOW - (sinceHours + handledHoursAgo) * 3600_000).toISOString(),
    handledAt: new Date(NOW - handledHoursAgo * 3600_000).toISOString(),
  });

  it('reports nothing until a blocker has actually been cleared', () => {
    expect(computeClearTime([], NOW)).toEqual({ cleared: 0 });
    expect(computeClearTime([{ handledAt: new Date(NOW).toISOString() }], NOW)).toEqual({
      cleared: 0,
    });
  });

  it('takes the median so one runaway blocker does not set the number', () => {
    const out = computeClearTime([cleared(4, 1), cleared(8, 1), cleared(400, 1)], NOW);
    expect(out.cleared).toBe(3);
    expect(out.medianHours).toBe(8);
  });

  it('compares the last 30 days against the 30 before that', () => {
    const out = computeClearTime([cleared(6, 24), cleared(48, 24 * 45)], NOW);
    expect(out.medianHours).toBe(6);
    expect(out.priorMedianHours).toBe(48);
  });

  it('ignores a nonsensical negative duration', () => {
    const out = computeClearTime(
      [
        {
          blockerSince: new Date(NOW).toISOString(),
          handledAt: new Date(NOW - 3600_000).toISOString(),
        },
      ],
      NOW,
    );
    expect(out.cleared).toBe(0);
  });
});

describe('insights — scoping reference', () => {
  const report = (memberId: string, items: unknown[]) => ({ memberId, items }) as never;
  const shipped = (title: string, complexity: number, cost: number) => ({
    title,
    status: 'shipped',
    rubric: { complexity, impact: 3, execution: 4, executionLabel: 'solid', rationale: 'r' },
    evidence: { sessionIds: [], costUsd: cost, files: 0, commands: 0 },
  });

  it('groups shipped work by difficulty and reports the median cost', () => {
    const out = computeScopingReference([
      report('a', [shipped('x', 3, 100), shipped('y', 3, 200), shipped('z', 3, 300)]),
      report('b', [shipped('big', 5, 900)]),
    ]);
    expect(out).toEqual([
      { complexity: 3, shipped: 3, medianCostUsd: 200 },
      { complexity: 5, shipped: 1, medianCostUsd: 900 },
    ]);
  });

  it('deduplicates the same item across overlapping windows', () => {
    // "Today" sits inside "This Week" sits inside "This Month" — counting the
    // same work three times would quietly distort every figure.
    const out = computeScopingReference([
      report('a', [shipped('same thing', 4, 400)]),
      report('a', [shipped('same thing', 4, 400)]),
      report('a', [shipped('same thing', 4, 400)]),
    ]);
    expect(out).toEqual([{ complexity: 4, shipped: 1, medianCostUsd: 400 }]);
  });

  it('ignores unfinished work — only completed items are a reference', () => {
    const out = computeScopingReference([
      report('a', [{ ...shipped('wip', 3, 500), status: 'in_progress' }]),
    ]);
    expect(out).toEqual([]);
  });
});
