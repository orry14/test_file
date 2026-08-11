import { ProjectRegistry, canonicalizerFrom } from './project-registry.js';
import type { RopeProject, SessionSummary } from './ropeteam.types.js';

const T0 = '2026-08-10T10:00:00.000Z';
const T1 = '2026-08-11T10:00:00.000Z';

const fresh = () => new ProjectRegistry([]);

const sess = (project: string, endedAt: string): SessionSummary =>
  ({ sessionId: `s-${project}-${endedAt}`, project, startedAt: T0, endedAt }) as SessionSummary;

describe('ProjectRegistry — identity folding', () => {
  it('a fuller name upgrades the canonical and keeps the old key as an alias', () => {
    // Measured drift: an old desktop sent "api", the manifest fix sends
    // "ropeteam-api". One project, and the manifest name wins the label.
    const reg = fresh();
    reg.absorb('api', T0);
    const p = reg.absorb('ropeteam-api', T1);
    expect(p.name).toBe('ropeteam-api');
    expect(p.key).toBe('ropeteam-api');
    expect(p.aliases).toContain('api');
    expect(reg.resolve('api')).toBe(p);
    expect(reg.changed()).toHaveLength(1);
  });

  it('a shorter name joins an existing fuller one as an alias', () => {
    const reg = fresh();
    reg.absorb('ropeteam-api', T0);
    const p = reg.absorb('api', T1);
    expect(p.key).toBe('ropeteam-api');
    expect(p.aliases).toContain('api');
  });

  it('an ambiguous short name stays its own bucket — merging has no symptom', () => {
    const reg = fresh();
    reg.absorb('ropeteam-api', T0);
    reg.absorb('comex-api', T0);
    const p = reg.absorb('api', T1);
    expect(p.key).toBe('api');
    expect(reg.resolve('ropeteam-api')?.aliases).toEqual([]);
  });

  it('suffix folding never runs against aliases', () => {
    // With "app" an alias of ropeteam-app, "companion-app" must not fold in —
    // an alias like "app" would suck in every *-app repo.
    const reg = fresh();
    reg.absorb('app', T0);
    reg.absorb('ropeteam-app', T0);
    const p = reg.absorb('companion-app', T1);
    expect(p.key).toBe('companion-app');
  });

  it('resolution is case- and whitespace-insensitive; unknown names pass through', () => {
    const reg = fresh();
    reg.absorb('Ropeteam-API ', T0);
    expect(reg.canonicalName('ropeteam-api')).toBe('Ropeteam-API');
    expect(reg.canonicalName('never-seen')).toBe('never-seen');
  });

  it('replaying the same names changes nothing', () => {
    // The desktop resends its whole series on the first heartbeat, so
    // absorption must be idempotent under full replay.
    const reg = fresh();
    reg.absorb('ropeteam-api', T0);
    reg.absorb('api', T0);
    const before = reg.changed().length;
    reg.absorb('ropeteam-api', T1);
    reg.absorb('api', T1);
    expect(reg.changed().length).toBe(before);
  });
});

describe('ProjectRegistry — rolling roster', () => {
  it('mirrors the sessions a member currently holds, keyed on LAST activity', () => {
    const reg = fresh();
    reg.absorb('ropeteam-api', T0);
    reg.setMemberActivity('abhi', [sess('ropeteam-api', T0), sess('ropeteam-api', T1)]);
    const p = reg.resolve('ropeteam-api')!;
    expect(p.members).toEqual([{ memberId: 'abhi', lastActiveAt: T1 }]);
  });

  it('an alias-named session still lands on the canonical roster', () => {
    const reg = fresh();
    reg.absorb('ropeteam-api', T0);
    reg.absorb('api', T0);
    reg.setMemberActivity('abhi', [sess('api', T1)]);
    expect(reg.resolve('ropeteam-api')!.members.map((m) => m.memberId)).toEqual(['abhi']);
  });

  it('a member whose sessions left the snapshot leaves the roster', () => {
    // Privacy, retraction, the floor and the cap all prune sessions — the
    // roster follows the snapshot, so they prune it too.
    const reg = fresh();
    reg.absorb('ropeteam-api', T0);
    reg.setMemberActivity('abhi', [sess('ropeteam-api', T0)]);
    reg.setMemberActivity('abhi', []);
    expect(reg.resolve('ropeteam-api')!.members).toEqual([]);
  });

  it('one member never disturbs another', () => {
    const reg = fresh();
    reg.absorb('ropeteam-api', T0);
    reg.setMemberActivity('abhi', [sess('ropeteam-api', T0)]);
    reg.setMemberActivity('danie', [sess('ropeteam-api', T1)]);
    reg.setMemberActivity('abhi', []);
    expect(reg.resolve('ropeteam-api')!.members).toEqual([{ memberId: 'danie', lastActiveAt: T1 }]);
  });

  it('unchanged activity marks nothing dirty', () => {
    const reg = fresh();
    reg.absorb('ropeteam-api', T0);
    reg.setMemberActivity('abhi', [sess('ropeteam-api', T1)]);
    const before = reg.changed().length;
    reg.setMemberActivity('abhi', [sess('ropeteam-api', T1)]);
    expect(reg.changed().length).toBe(before);
  });
});

describe('canonicalizerFrom', () => {
  it('renames through keys and aliases, passes unknowns through', () => {
    const docs: RopeProject[] = [
      {
        id: 'api',
        key: 'ropeteam-api',
        name: 'ropeteam-api',
        aliases: ['api'],
        members: [],
        createdAt: T0,
        updatedAt: T0,
      },
    ];
    const canon = canonicalizerFrom(docs);
    expect(canon('api')).toBe('ropeteam-api');
    expect(canon('ROPETEAM-API')).toBe('ropeteam-api');
    expect(canon('wordambush')).toBe('wordambush');
  });
});
