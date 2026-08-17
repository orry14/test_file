import { describe, expect, it, jest } from '@jest/globals';
import { DocSweepService } from './doc-sweep.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import type { OrgsRepository } from '../orgs/orgs.repository.js';
import type { DocLlmClient } from './doc-llm.client.js';
import type { DocService } from './doc.service.js';
import type { ProjectDocKind, RopeProject } from './ropeteam.types.js';

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

const project = (key: string, lastActiveAt: string): RopeProject => ({
  id: key,
  key,
  name: key,
  aliases: [],
  members: [{ memberId: 'abhi', lastActiveAt }],
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: lastActiveAt,
});

type Refresh = (projectKey: string, kind: ProjectDocKind) => Promise<boolean>;

const build = (repo: RopeteamRepository, refresh: Refresh, configured = true) => {
  const svc = new DocSweepService(
    { listAll: async () => [{ id: 'o1', timezone: 'UTC' }] } as unknown as OrgsRepository,
    repo,
    { refreshDocInBackground: refresh } as unknown as DocService,
    { isConfigured: () => configured } as unknown as DocLlmClient,
  );
  clearInterval((svc as unknown as { timer: NodeJS.Timeout }).timer);
  return svc;
};

describe('DocSweepService — docs exist when no member device is running', () => {
  it('offers both kinds for a recently idle project', async () => {
    const repo = new RopeteamRepository();
    await repo.saveProject(project('alpha', minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh).tick();
    expect(got.generated).toBe(2);
    expect(refresh.mock.calls).toEqual([
      ['alpha', 'prd'],
      ['alpha', 'decisions'],
    ]);
  });

  it("gives a member's own device the first claim on a fresh pause", async () => {
    const repo = new RopeteamRepository();
    await repo.saveProject(project('alpha', minutesAgo(5)));
    const refresh = jest.fn<Refresh>(async () => true);
    await build(repo, refresh).tick();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('leaves a long-idle project alone — its docs are settled', async () => {
    const repo = new RopeteamRepository();
    await repo.saveProject(project('alpha', minutesAgo(27 * 60)));
    const refresh = jest.fn<Refresh>(async () => true);
    await build(repo, refresh).tick();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('does nothing without a server key — devices own generation there', async () => {
    const repo = new RopeteamRepository();
    await repo.saveProject(project('alpha', minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh, false).tick();
    expect(refresh).not.toHaveBeenCalled();
    expect(got).toEqual({ generated: 0, skipped: 0 });
  });

  it('can be turned off by env without removing the key', async () => {
    const repo = new RopeteamRepository();
    await repo.saveProject(project('alpha', minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    process.env.ROPETEAM_DOC_SWEEP = 'false';
    try {
      const got = await build(repo, refresh).tick();
      expect(refresh).not.toHaveBeenCalled();
      expect(got).toEqual({ generated: 0, skipped: 0 });
    } finally {
      delete process.env.ROPETEAM_DOC_SWEEP;
    }
  });
});
