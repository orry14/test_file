import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import type { TasksService } from '../tasks/tasks.service.js';
import { InProcessChatStreamBus } from './chat-stream.bus.js';
import { ChatStreamRegistry, type StreamSubscriber } from './chat-stream.registry.js';
import { ChatRepository } from './chat.repository.js';
import { ChatService } from './chat.service.js';
import { projectChannelKey } from './chat.types.js';
import { ThreadAccess } from './thread-access.js';
import { WorkAgentListener } from './work-agent.listener.js';
import { ProjectAccessService } from '../ropeteam/project-access.service.js';

/**
 * Collab opens a project's DOCS. It must not open the project's ROOM.
 *
 * ── THE BUG THIS FILE EXISTS FOR ───────────────────────────────────────────
 * A collaborator who syncs work under the project's name joins the DERIVED
 * roster (ProjectRegistry.setMemberActivity), and the project chat door read
 * that same roster — `ChatRepository.findChannelProject()` queries the very
 * ROPE_PROJECT document. So a grant whose only scope is `docs` also handed over
 * the team's conversation: free-form discussion, verbatim blocker text, and
 * collision heads-ups.
 *
 * Three things made it worse than a single missing check:
 *   · one read called markThreadRead → upsertMembership, and the door's
 *     membership clause then admitted them FOREVER, outliving both the roster
 *     and the revoke;
 *   · `listTeammateIds` seeds its set with the caller, so a collaborator on the
 *     roster satisfied "do I share a team with anyone here?" against their OWN
 *     entry;
 *   · and it cut the other way too — a collaborator in `mayName`'s audience is
 *     nobody's teammate, which silently suppressed the NATIVE team's collision
 *     and blocker posts for a rolling week.
 *
 * No new scope was added. `ProjectAccessScope` is still exactly `'docs'`; what
 * changed is that the chat door now asks for NATIVE membership.
 */

const ORG = 'org-test';
const PROJECT = 'atlas-api';
const ROOM = projectChannelKey(ORG, PROJECT);

const NATIVE = 'native-1';
const COLLAB = 'collab-1';
const OUTSIDER = 'outsider-1';

const inOrg = <T>(actorId: string, fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: ORG, userId: actorId, role: 'member' as OrgRole }, fn);

const refuses = async (fn: () => Promise<unknown>): Promise<boolean> => {
  try {
    await fn();
    return false;
  } catch (e) {
    return e instanceof ForbiddenException;
  }
};

describe('Collab grants do not open the project room', () => {
  let repo: ChatRepository;
  let access: ThreadAccess;
  let chat: ChatService;
  let teammates: Set<string>;

  beforeEach(() => {
    repo = new ChatRepository();
    teammates = new Set<string>();
    // Both people have synced work to the project, so BOTH are on the derived
    // roster. That is the whole point: the roster cannot tell them apart.
    repo.setChannelProjects([
      {
        key: PROJECT,
        name: PROJECT,
        members: [
          { memberId: NATIVE, lastActiveAt: '2026-08-18T10:00:00.000Z' },
          { memberId: COLLAB, lastActiveAt: '2026-08-18T10:00:00.000Z' },
        ],
      },
    ]);
    const users = {
      findByIdOrNull: async (id: string) => ({ id, status: 'active' }),
      findManyByIds: async () => new Map(),
      listHiddenFromPeers: async () => new Set<string>(),
    } as never;
    const teams = {
      // Everyone is their own teammate — the detail behind the self-match hole.
      listTeammateIds: async (id: string) => new Set<string>([id, ...teammates]),
      visibleToAll: async () => true,
    } as never;
    access = new ThreadAccess(users, teams, undefined, repo);
    chat = new ChatService(
      repo,
      {} as TasksService,
      access,
      teams,
      users,
      new InProcessChatStreamBus(),
      new EventEmitter2(),
    );
  });

  const grant = (status: 'pending' | 'active' | 'revoked' | 'declined'): void =>
    repo.setProjectAccess(PROJECT, COLLAB, status);

  // ── the door, per standing ────────────────────────────────────────────────
  it('native member → chat allowed', async () => {
    await inOrg(NATIVE, async () => {
      await expect(access.assertCanAccess(NATIVE, ROOM)).resolves.toBeUndefined();
    });
  });

  it('active collaborator → chat denied', async () => {
    grant('active');
    await inOrg(COLLAB, async () => {
      expect(await refuses(() => access.assertCanAccess(COLLAB, ROOM))).toBe(true);
    });
  });

  it('pending collaborator → chat denied', async () => {
    grant('pending');
    await inOrg(COLLAB, async () => {
      expect(await refuses(() => access.assertCanAccess(COLLAB, ROOM))).toBe(true);
    });
  });

  it('revoked collaborator → chat denied', async () => {
    grant('revoked');
    await inOrg(COLLAB, async () => {
      expect(await refuses(() => access.assertCanAccess(COLLAB, ROOM))).toBe(true);
    });
  });

  it('declined collaborator → chat denied', async () => {
    grant('declined');
    await inOrg(COLLAB, async () => {
      expect(await refuses(() => access.assertCanAccess(COLLAB, ROOM))).toBe(true);
    });
  });

  /**
   * The sticky path. One visit while the grant was active wrote a
   * CHAT_THREAD_MEMBER row, and the door's third clause honoured it
   * unconditionally — so access survived the revoke that was supposed to end it.
   */
  it('revoked collaborator with an existing membership row → still denied', async () => {
    grant('active');
    await inOrg(COLLAB, async () => {
      // The visit that used to make it permanent.
      await repo.upsertMembership({
        userId: COLLAB,
        threadKey: ROOM,
        threadKind: 'channel',
        readCursor: null,
        joinedAt: '2026-08-18T10:00:00.000Z',
      });
      expect(await repo.findMembership(COLLAB, ROOM)).not.toBeNull();
    });
    grant('revoked');
    await inOrg(COLLAB, async () => {
      expect(await refuses(() => access.assertCanAccess(COLLAB, ROOM))).toBe(true);
    });
  });

  // ── every surface, not just the one door ──────────────────────────────────
  it('an active collaborator cannot read, post, react or mark-read', async () => {
    grant('active');
    const posted = await inOrg(NATIVE, () => chat.postToThread(NATIVE, ROOM, 'internal chatter'));
    await inOrg(COLLAB, async () => {
      expect(await refuses(() => chat.readThread(COLLAB, ROOM))).toBe(true);
      expect(await refuses(() => chat.postToThread(COLLAB, ROOM, 'hello'))).toBe(true);
      expect(await refuses(() => chat.react(COLLAB, ROOM, posted.id, '👍'))).toBe(true);
      expect(await refuses(() => chat.markThreadRead(COLLAB, ROOM))).toBe(true);
    });
  });

  it('an active collaborator receives nothing on the push stream', async () => {
    grant('active');
    const bus = new InProcessChatStreamBus();
    const registry = new ChatStreamRegistry(bus, access);
    registry.onModuleInit();
    const seen: unknown[] = [];
    const sub: StreamSubscriber = {
      userId: COLLAB,
      orgId: ORG,
      role: 'member',
      emit: (_e, data) => seen.push(data),
    };
    const drop = registry.add(sub);
    bus.publish({ orgId: ORG, threadKey: ROOM, kind: 'message' } as never);
    await new Promise((r) => setImmediate(r));
    // Presence frames are not thread content; nothing from the room lands.
    expect(seen.filter((d) => JSON.stringify(d).includes(ROOM))).toEqual([]);
    drop();
    registry.onModuleDestroy();
  });

  // ── native behaviour, unchanged ───────────────────────────────────────────
  it('a teammate of a project member still walks in — the manual-join door', async () => {
    teammates = new Set([NATIVE]);
    await inOrg(OUTSIDER, async () => {
      await expect(access.assertCanAccess(OUTSIDER, ROOM)).resolves.toBeUndefined();
    });
  });

  /**
   * The self-match. `listTeammateIds` includes the caller, so clause 2 used to
   * match a roster member against their own entry. It was unreachable while
   * clause 1 admitted every roster member; tightening clause 1 made it live.
   */
  it('a collaborator cannot satisfy the teammate clause with their own roster entry', async () => {
    grant('active');
    teammates = new Set<string>(); // shares a team with nobody
    await inOrg(COLLAB, async () => {
      expect(await refuses(() => access.assertCanAccess(COLLAB, ROOM))).toBe(true);
    });
  });

  it('a native member whose roster entry decayed keeps the room via membership', async () => {
    repo.setChannelProjects([
      { key: PROJECT, name: PROJECT, members: [{ memberId: NATIVE, lastActiveAt: '2026-08-18T10:00:00.000Z' }] },
    ]);
    await inOrg(OUTSIDER, async () => {
      await repo.upsertMembership({
        userId: OUTSIDER,
        threadKey: ROOM,
        threadKind: 'channel',
        readCursor: null,
        joinedAt: '2026-08-01T10:00:00.000Z',
      });
      // No grant row was ever written for them, so Collab is not in the picture.
      await expect(access.assertCanAccess(OUTSIDER, ROOM)).resolves.toBeUndefined();
    });
  });

  it('org staff are unaffected', async () => {
    grant('revoked');
    await runInOrg({ orgId: ORG, userId: 'admin-1', role: 'admin' as OrgRole }, async () => {
      await expect(access.assertCanAccess('admin-1', ROOM, 'admin')).resolves.toBeUndefined();
    });
  });

  it('adds no scope — a grant still opens `docs` and nothing else', () => {
    // G.2 changed a door, not the grant. If a `chat` scope is ever wanted it
    // needs its own product design (consent, and what the room's audience then
    // means), so its absence is asserted rather than assumed.
    expect(ProjectAccessService.DEFAULT_SCOPES).toEqual(['docs']);
  });

  it('another org’s key still refuses whatever the roster says', async () => {
    await inOrg(NATIVE, async () => {
      expect(
        await refuses(() =>
          access.assertCanAccess(NATIVE, projectChannelKey('other-org', PROJECT)),
        ),
      ).toBe(true);
    });
  });
});

/**
 * The reverse harm: a collaborator on the roster is nobody's teammate, so
 * counting them in the room's audience made `visibleToAll` false for everyone
 * and silently muted the NATIVE team's agent posts.
 */
describe('a collaborator does not suppress the native team’s room posts', () => {
  let repo: ChatRepository;
  let listener: WorkAgentListener;
  let visibleToAll: jest.Mock<(viewers: string[], candidate: string) => Promise<boolean>>;

  beforeEach(() => {
    repo = new ChatRepository();
    repo.setChannelProjects([
      {
        key: PROJECT,
        name: PROJECT,
        members: [
          { memberId: 'u-1', lastActiveAt: new Date().toISOString() },
          { memberId: 'u-2', lastActiveAt: new Date().toISOString() },
          { memberId: COLLAB, lastActiveAt: new Date().toISOString() },
        ],
      },
    ]);
    repo.setProjectAccess(PROJECT, COLLAB, 'active');
    // The real rule: a collaborator shares a team with nobody here, so any
    // audience containing them makes this false.
    visibleToAll = jest.fn(async (viewers: string[]) => !viewers.includes(COLLAB));
    const users = {
      findByIdOrNull: async () => null,
      findManyByIds: async (ids: string[]) =>
        new Map(ids.map((id) => [id, { id, name: `Name of ${id}`, email: '' }])),
      listHiddenFromPeers: async () => new Set<string>(),
    } as never;
    const teams = { listTeammateIds: async () => new Set<string>(), visibleToAll } as never;
    const chat = new ChatService(
      repo,
      {} as TasksService,
      { assertCanAccess: jest.fn(async () => undefined) } as never,
      teams,
      users,
      new InProcessChatStreamBus(),
      new EventEmitter2(),
    );
    listener = new WorkAgentListener(chat, repo, users, teams);
  });

  it('the collision heads-up still posts, and the audience excludes the collaborator', async () => {
    const posted = await runInOrg({ orgId: ORG, userId: 'u-1', role: 'member' }, () =>
      listener.headsUp({
        orgId: ORG,
        projectKey: PROJECT,
        windowFrom: '2026-08-10T00:00:00.000Z',
        pairs: [{ a: 'u-1', b: 'u-2', sharedDirs: ['src/auth'] }],
      } as never),
    );
    // Before the fix this was 0 — the room post and both DMs were suppressed.
    expect(posted).toBeGreaterThan(0);
    const rows = await repo.listThread(ROOM);
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toContain('Name of u-1');

    // The audience actually asked about is the NATIVE roster only.
    for (const call of visibleToAll.mock.calls) {
      expect(call[0]).not.toContain(COLLAB);
    }
    expect(visibleToAll).toHaveBeenCalled();
  });
});
