import { describe, expect, it, jest } from '@jest/globals';
import { StorySweepService } from './story-sweep.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { resolveReportWindow } from './report-window.js';
import type { OrgsRepository } from '../orgs/orgs.repository.js';
import type { StoryLlmClient } from './story-llm.client.js';
import type { StoryService, StoryWindow } from './story.service.js';
import type { DevSnapshot, ProgressStory } from './ropeteam.types.js';

const snapshot = (id: string, lastActivity: string): DevSnapshot =>
  ({
    id,
    name: id,
    role: 'member',
    initials: id.slice(0, 2).toUpperCase(),
    status: 'active',
    lastActivity,
    windows: {} as DevSnapshot['windows'],
    live: null,
    trail: [],
    lastShot: null,
    sessions: [],
    checkins: [],
    signals: {},
  }) as DevSnapshot;

const story = (memberId: string, windowFrom: string, createdAt: string): ProgressStory =>
  ({
    id: `${memberId}:${windowFrom}`,
    memberId,
    windowFrom,
    windowTo: createdAt,
    windowLabel: 'This Week',
    narrative: 'n',
    model: 'm',
    createdAt,
  }) as unknown as ProgressStory;

type Refresh = (memberId: string, window: StoryWindow) => Promise<boolean>;

const build = (repo: RopeteamRepository, refresh: Refresh, configured = true) => {
  const svc = new StorySweepService(
    { listAll: async () => [{ id: 'o1', timezone: 'UTC' }] } as unknown as OrgsRepository,
    repo,
    { refreshStoryForSweep: refresh } as unknown as StoryService,
    { isConfigured: () => configured } as unknown as StoryLlmClient,
  );
  clearInterval((svc as unknown as { timer: NodeJS.Timeout }).timer);
  return svc;
};

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const WEEK = () => resolveReportWindow({ label: 'This Week' }, 'UTC').from;

describe('StorySweepService — a story exists when the member is away', () => {
  it('fills the week arc for a recently active member', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh).tick();
    expect(got.generated).toBe(1);
    expect(refresh.mock.calls.map(([id, w]) => [id, w.label, w.from])).toEqual([
      ['abhi', 'This Week', WEEK()],
    ]);
  });

  it('leaves long-idle members alone', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(27 * 60)));
    const refresh = jest.fn<Refresh>(async () => true);
    await build(repo, refresh).tick();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("gives the member's own device the first claim on a fresh pause", async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(5)));
    const refresh = jest.fn<Refresh>(async () => true);
    await build(repo, refresh).tick();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('respects the age floor on a story that already exists', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(20)));
    // Stale (worked after it was written) but under the half-hour floor.
    await repo.saveStory(story('abhi', WEEK(), minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh).tick();
    expect(refresh).not.toHaveBeenCalled();
    expect(got).toEqual({ generated: 0, skipped: 1 });
  });

  it('skips a story when nothing happened since it was written', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(120)));
    await repo.saveStory(story('abhi', WEEK(), minutesAgo(60)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh).tick();
    expect(refresh).not.toHaveBeenCalled();
    expect(got.skipped).toBe(1);
  });

  it('regenerates a stale story past the floor', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(20)));
    await repo.saveStory(story('abhi', WEEK(), minutesAgo(60)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh).tick();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(got).toEqual({ generated: 1, skipped: 0 });
  });

  it('does nothing without a server key — devices own generation there', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh, false).tick();
    expect(refresh).not.toHaveBeenCalled();
    expect(got).toEqual({ generated: 0, skipped: 0 });
  });

  it('can be turned off by env without removing the key', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    process.env.ROPETEAM_STORY_SWEEP = 'false';
    try {
      const got = await build(repo, refresh).tick();
      expect(refresh).not.toHaveBeenCalled();
      expect(got).toEqual({ generated: 0, skipped: 0 });
    } finally {
      delete process.env.ROPETEAM_STORY_SWEEP;
    }
  });
});
