import { describe, expect, it } from '@jest/globals';
import {
  buildInsights,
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

describe('insights — concentration risk', () => {
  it('flags an expensive project with a single contributor', () => {
    const found = detectConcentrationRisk(
      digest({
        items: [item({ memberId: 'rajeesh', memberName: 'Rajeesh' })],
        projects: [
          { name: 'payments', costUsd: 640, memberIds: ['rajeesh'], shipped: 2, trend: 'converging' },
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
      item({ rubric: { ...item().rubric, complexity: 1 as RubricScore }, evidence: { sessionIds: [], costUsd: 300, files: 0, commands: 0 } }),
      item({ rubric: { ...item().rubric, complexity: 5 as RubricScore }, evidence: { sessionIds: [], costUsd: 400, files: 0, commands: 0 } }),
    ]);
    expect(found).toHaveLength(1);
    expect(found[0].title).toContain('$300');
  });

  it('stays quiet when trivial work is a small share of spend', () => {
    const found = detectModelFit([
      item({ rubric: { ...item().rubric, complexity: 1 as RubricScore }, evidence: { sessionIds: [], costUsd: 20, files: 0, commands: 0 } }),
      item({ rubric: { ...item().rubric, complexity: 5 as RubricScore }, evidence: { sessionIds: [], costUsd: 900, files: 0, commands: 0 } }),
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
    const md = buildOnePager(cur, buildInsights({
      digest: cur,
      previous: prev,
      reports: [],
      snapshots: [],
      acknowledged: new Set(),
      now: NOW,
    }));

    expect(md).toContain('# Team update — This Week');
    expect(md).toContain('A shipping week.');
    expect(md).toContain('**1 items shipped** (+1 vs last)');
    expect(md).toContain('**Tenant scoping** (api) — Rajeesh. cross-cutting change');
    expect(md).toContain('Scores describe the work, not the people');
  });
});
