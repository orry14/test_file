import { beforeEach, describe, expect, it } from '@jest/globals';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import type { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import type { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgsService } from '../orgs/orgs.service.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { InvitesService } from '../invites/invites.service.js';
import { TeamsRepository } from '../teams/teams.repository.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersRepository } from '../users/users.repository.js';
import { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import { DocLlmClient } from './doc-llm.client.js';
import { DocService } from './doc.service.js';
import type { NapsterClient } from './napster-client.js';
import type { NapsterKbSyncService } from './napster-kb-sync.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { ReportLlmClient } from './report-llm.client.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import { ToolSessionStore } from './tool-session.store.js';
import type { RopeProject } from './ropeteam.types.js';

/**
 * PROJECT DISCOVERY AND ACCESS REQUESTS.
 *
 * ── THE PROBLEM THIS SOLVES ────────────────────────────────────────────────
 * Every context tool takes a `projectKey` and nothing ever said which keys
 * exist, so the model guessed. The acceptance audit caught it guessing
 * "ropeteam" from inside a checkout named "ropeteam-monorepo" — a real,
 * different project with different documents. A wrong guess is not a failed
 * lookup; it is confidently reading someone else's context.
 *
 * ── THE DEADLOCK IT HAD TO BREAK ───────────────────────────────────────────
 * "Only list what they can access" and "let them request what they cannot
 * access" cannot both hold literally: you can never request something you are
 * never allowed to see. The resolution is an explicit opt-in — a project is
 * advertised to non-members only when someone set `discoverable`, and being
 * advertised buys nothing but the right to ask.
 */

const ORG = 'org-test';
const inOrg = <T>(actorId: string, role: OrgRole, fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: ORG, userId: actorId, role }, fn);

const user = (id: string, over: Partial<User> = {}): User =>
  ({
    id,
    email: `${id}@example.com`,
    role: 'member',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as User;

const project = (key: string, memberIds: string[], discoverable?: boolean): RopeProject => ({
  id: key,
  key,
  name: key,
  aliases: [],
  members: memberIds.map((memberId) => ({
    memberId,
    lastActiveAt: '2026-07-29T10:00:00.000Z',
  })),
  createdBy: memberIds[0],
  discoverable,
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-29T10:00:00.000Z',
});

const shotStorageStub = {
  configured: false,
  key: () => '',
  put: async () => null,
  presign: async () => null,
  remove: async () => undefined,
} as unknown as ShotStorageService;
const invitesStub = {
  createInvites: async () => ({ invited: [], skipped: [], failed: [] }),
} as unknown as InvitesService;
const orgsStub = { findById: async () => null } as unknown as OrgsRepository;
const activeMembershipsStub = {
  listForUser: async () => [],
} as unknown as MembershipsRepository;

describe('Project discovery and access requests', () => {
  let repo: RopeteamRepository;
  let service: DocService;
  let access: ProjectAccessService;

  beforeEach(async () => {
    const usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
    const cfg = {
      ropeteam: { titlingApiKey: '', historyFrom: '', storyApiKey: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    repo = new RopeteamRepository();
    const ropeteam = new RopeteamService(
      repo,
      users,
      teams,
      new MailService({} as AppConfigService),
      { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService,
      {
        env: () => ({ apiKey: '', companionId: '', voiceId: '', provider: '', functionIds: [] }),
      } as unknown as NapsterClient,
      cfg,
      new ToolSessionStore(),
      shotStorageStub,
      invitesStub,
      orgsStub,
      {} as unknown as OrgsService,
      {} as unknown as MembershipsRepository,
    );
    const events = new EventEmitter2();
    access = new ProjectAccessService(repo, users, events);
    service = new DocService(
      repo,
      ropeteam,
      teams,
      access,
      new DocLlmClient(cfg, new ReportLlmClient(cfg)),
      cfg,
      events,
    );

    await usersRepo.create(user('owner'));
    await usersRepo.create(user('newbie'));
    await usersRepo.create(user('admin', { role: 'admin' }));
    await inOrg('owner', 'member', async () => {
      // `open` is advertised. `secret` is not. `owner` works on both.
      await repo.saveProject(project('open', ['owner'], true));
      await repo.saveProject(project('secret', ['owner']));
    });
  });

  // ── discovery ─────────────────────────────────────────────────────────────

  it('a member sees their own projects under `mine`, with nothing else', async () => {
    await inOrg('owner', 'member', async () => {
      const { mine, discoverable } = await service.listProjectsFor('owner');
      expect(mine.map((p) => p.key).sort()).toEqual(['open', 'secret']);
      expect(mine.every((p) => p.via === 'member')).toBe(true);
      expect(discoverable).toEqual([]);
    });
  });

  it('a newcomer sees ONLY the discoverable project, and only as requestable', async () => {
    await inOrg('newbie', 'member', async () => {
      const { mine, discoverable } = await service.listProjectsFor('newbie');
      expect(mine).toEqual([]);
      expect(discoverable).toHaveLength(1);
      expect(discoverable[0]).toMatchObject({ key: 'open', requestable: true, via: 'discoverable' });
    });
  });

  it('an undiscoverable project is invisible to a non-member — the whole point', async () => {
    await inOrg('newbie', 'member', async () => {
      const all = await service.listProjectsFor('newbie');
      const keys = [...all.mine, ...all.discoverable].map((p) => p.key);
      expect(keys).not.toContain('secret');
    });
  });

  it('a discovery listing carries no context — names and head-counts only', async () => {
    await inOrg('newbie', 'member', async () => {
      const { discoverable } = await service.listProjectsFor('newbie');
      // Whatever else changes, these keys must never appear on a listing.
      for (const forbidden of ['sections', 'entries', 'members', 'sessions', 'files', 'email', 'lastActiveAt']) {
        expect(Object.keys(discoverable[0])).not.toContain(forbidden);
      }
      // Head-count is allowed; activity timestamp is not — a non-member must
      // not learn how recently a project they cannot read was worked on.
      expect(discoverable[0].memberCount).toBe(1);
      expect(discoverable[0].lastActiveAt).toBeUndefined();
    });
  });

  it('a granted collaborator moves from `discoverable` to `mine`', async () => {
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'open', 'newbie');
      await access.respond('newbie', 'open', true);
    });
    await inOrg('newbie', 'member', async () => {
      const { mine, discoverable } = await service.listProjectsFor('newbie');
      expect(mine.map((p) => p.key)).toEqual(['open']);
      expect(mine[0].via).toBe('collaborator');
      expect(discoverable).toEqual([]);
    });
  });

  it('a revoke drops the project out of `mine` on the very next listing', async () => {
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'open', 'newbie');
      await access.respond('newbie', 'open', true);
      await access.revoke('owner', 'open', 'newbie');
    });
    await inOrg('newbie', 'member', async () => {
      const { mine } = await service.listProjectsFor('newbie');
      expect(mine).toEqual([]);
    });
  });

  it('org staff see everything, and it is labelled as staff access', async () => {
    await inOrg('admin', 'admin', async () => {
      const { mine } = await service.listProjectsFor('admin', 'admin');
      expect(mine.map((p) => p.key).sort()).toEqual(['open', 'secret']);
      expect(mine.every((p) => p.via === 'staff')).toBe(true);
    });
  });

  // ── requests ──────────────────────────────────────────────────────────────

  it('a member can request a discoverable project, and it opens nothing', async () => {
    await inOrg('newbie', 'member', async () => {
      const grant = await access.request('newbie', 'open');
      expect(grant.status).toBe('requested');
      // The row exists and still admits nothing.
      expect(await service.canRead('newbie', 'open')).toBe(false);
    });
  });

  it('requesting an UNDISCOVERABLE project answers as if it does not exist', async () => {
    // Anything more specific would turn this endpoint into an oracle: try every
    // key and read the org's project list off the error messages.
    await inOrg('newbie', 'member', async () => {
      await expect(access.request('newbie', 'secret')).rejects.toThrow(/Unknown project/);
    });
  });

  it('an approver grants the request, and access begins', async () => {
    await inOrg('newbie', 'member', () => access.request('newbie', 'open'));
    await inOrg('owner', 'member', async () => {
      const decided = await access.decide('owner', 'open', 'newbie', true);
      expect(decided.status).toBe('active');
    });
    await inOrg('newbie', 'member', async () => {
      expect(await service.canRead('newbie', 'open')).toBe(true);
    });
  });

  it('a declined request leaves no access, and can be asked again later', async () => {
    await inOrg('newbie', 'member', () => access.request('newbie', 'open'));
    await inOrg('owner', 'member', () => access.decide('owner', 'open', 'newbie', false));
    await inOrg('newbie', 'member', async () => {
      expect(await service.canRead('newbie', 'open')).toBe(false);
      const again = await access.request('newbie', 'open');
      expect(again.status).toBe('requested');
    });
  });

  it('NOBODY may approve their own request', async () => {
    // The requester is on no roster, so `assertCanAdminister` already refuses —
    // but a project member who requested a DIFFERENT project must not be able
    // to self-approve either, so the check is explicit rather than incidental.
    await inOrg('newbie', 'member', () => access.request('newbie', 'open'));
    await inOrg('newbie', 'member', async () => {
      await expect(access.decide('newbie', 'open', 'newbie', true)).rejects.toThrow();
    });
    await inOrg('newbie', 'member', async () => {
      expect(await service.canRead('newbie', 'open')).toBe(false);
    });
  });

  it('a stranger cannot approve someone else’s request', async () => {
    await inOrg('newbie', 'member', () => access.request('newbie', 'open'));
    await inOrg('admin', 'member', async () => {
      // 'admin' passed here as a plain member — no org-staff role.
      await expect(access.decide('admin', 'open', 'newbie', true)).rejects.toThrow(
        /Only people working on this project/,
      );
    });
  });

  it('a REVOKED member cannot re-request their way back in', async () => {
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'open', 'newbie');
      await access.respond('newbie', 'open', true);
      await access.revoke('owner', 'open', 'newbie');
    });
    await inOrg('newbie', 'member', async () => {
      await expect(access.request('newbie', 'open')).rejects.toThrow(/revoked/i);
      expect(await service.canRead('newbie', 'open')).toBe(false);
    });
  });

  it('a `requested` row is never mistaken for a grant by the read door', async () => {
    await inOrg('newbie', 'member', async () => {
      await access.request('newbie', 'open');
      await expect(service.getDocs('newbie', 'open')).rejects.toThrow(/not visible/);
    });
  });

  it('requesting a project you already work on is refused', async () => {
    await inOrg('owner', 'member', async () => {
      await expect(access.request('owner', 'open')).rejects.toThrow(/already work/);
    });
  });
});
