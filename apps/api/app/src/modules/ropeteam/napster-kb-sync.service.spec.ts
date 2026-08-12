import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import type { AppConfigService } from '../config/config.service.js';
import { UsersRepository } from '../users/users.repository.js';
import { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import type { NapsterClient } from './napster-client.js';
import { NapsterKbSyncService } from './napster-kb-sync.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { emptyWindows, type DevSnapshot } from './ropeteam.types.js';

function user(id: string): User {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id,
    email: `${id}@example.com`,
    name: `Name ${id}`,
    role: 'member',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  } as User;
}

function snapshotFor(memberId: string): DevSnapshot {
  return {
    id: memberId,
    name: `Name ${memberId}`,
    role: 'member',
    initials: 'NN',
    status: 'active',
    lastActivity: '2026-07-14T09:00:00.000Z',
    windows: emptyWindows(),
    live: null,
    trail: [],
    lastShot: null,
    sessions: [],
    checkins: [
      { ts: '2026-07-14T09:00:00.000Z', type: 'blocker', text: 'Waiting on staging access' },
    ],
    checkinCalls: [
      {
        id: 'call-1',
        ts: '2026-07-14T09:00:00.000Z',
        summary: "Here's your check-in. Done: reader refactor. Today: KB sync. Blockers: none.",
        transcript: [
          { role: 'assistant', text: 'Hi, welcome to your check-in.' },
          { role: 'user', text: 'I finished the reader refactor.' },
        ],
      },
    ],
    signals: {},
  };
}

describe('NapsterKbSyncService — capability URLs and digest rendering', () => {
  let repo: RopeteamRepository;
  let service: NapsterKbSyncService;
  const envBackup: Record<string, string | undefined> = {};

  beforeEach(async () => {
    envBackup.ROPETEAM_TOOL_KEY = process.env.ROPETEAM_TOOL_KEY;
    envBackup.ROPETEAM_TOOL_BASE_URL = process.env.ROPETEAM_TOOL_BASE_URL;
    process.env.ROPETEAM_TOOL_KEY = 'test-secret';
    process.env.ROPETEAM_TOOL_BASE_URL = 'https://api.example.com';

    const usersRepo = new UsersRepository();
    await usersRepo.create(user('edo'));
    const users = new UsersService(usersRepo, {} as AppConfigService);
    repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshotFor('edo'));
    const napster = { isConfigured: () => true } as unknown as NapsterClient;
    // Config empty — the spec drives everything through the ROPETEAM_* env
    // overrides set above, which win over config by design.
    const cfg = { ropeteam: { toolKey: '', toolBaseUrl: '' } } as unknown as AppConfigService;
    service = new NapsterKbSyncService(repo, users, napster, cfg);
  });

  afterEach(() => {
    process.env.ROPETEAM_TOOL_KEY = envBackup.ROPETEAM_TOOL_KEY;
    process.env.ROPETEAM_TOOL_BASE_URL = envBackup.ROPETEAM_TOOL_BASE_URL;
  });

  it('round-trips its own capability URL signature', () => {
    const url = new URL(service.fileUrl('edo', 'profile'));
    const exp = Number(url.searchParams.get('exp'));
    const sig = url.searchParams.get('sig') ?? '';
    expect(service.verifySignature('edo', 'profile', exp, sig)).toBe(true);
    // Tampered member, doc type, or expiry must all fail.
    expect(service.verifySignature('abhi', 'profile', exp, sig)).toBe(false);
    expect(service.verifySignature('edo', 'activity', exp, sig)).toBe(false);
    expect(service.verifySignature('edo', 'profile', 1000, sig)).toBe(false);
  });

  it('renders all three digests from the snapshot', async () => {
    const profile = await service.renderDoc('edo', 'profile');
    expect(profile).toContain('Name edo');

    const activity = await service.renderDoc('edo', 'activity');
    expect(activity).toContain('Waiting on staging access'); // open blocker surfaces

    const history = await service.renderDoc('edo', 'checkin-history');
    expect(history).toContain('reader refactor'); // transcript content surfaces
    expect(history).toContain('Check-in on 2026-07-14');
  });

  it('404s an unknown member', async () => {
    await expect(service.renderDoc('nobody', 'profile')).rejects.toThrow();
  });
});
