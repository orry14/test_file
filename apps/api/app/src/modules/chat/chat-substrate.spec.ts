import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import type { TasksService } from '../tasks/tasks.service.js';
import { runInOrg } from '../../common/context/org-context.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { InProcessChatStreamBus } from './chat-stream.bus.js';
import { ChatRepository } from './chat.repository.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ChatService } from './chat.service.js';
import { cursorOf, type ChatMessage } from './chat.types.js';
import type { ThreadAccess } from './thread-access.js';

const KEY = 'channel:org';

// The directory read needs teams + users; the substrate tests don't exercise it,
// so these stand in rather than dragging two real services into every case.
const stubTeams = { listTeammateIds: async () => new Set<string>() } as never;
// A real in-process bus: these specs can then assert what the stream WOULD
// deliver, not merely that a post succeeded.
const bus = new InProcessChatStreamBus();

const stubUsers = {
  findByIdOrNull: async () => null,
  findManyByIds: async () => new Map(),
  listHiddenFromPeers: async () => new Set<string>(),
} as never;

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: 'x',
  threadKey: KEY,
  fromId: 'u',
  toId: null,
  text: 't',
  createdAt: '2026-08-05T04:00:00.000Z',
  ...over,
});

/**
 * Chat writes now publish to the stream bus, and the publish carries the org so
 * fan-out can gate on it — so every one of these runs inside a tenant, exactly
 * as a real request does.
 */
const TEST_ORG = 'org-test';
const itInOrg = (name: string, fn: () => Promise<void>): void =>
  it(name, () => runInOrg({ orgId: TEST_ORG, userId: 'u-1', role: 'member' as OrgRole }, fn));

describe('chat substrate', () => {
  describe('composite cursor', () => {
    let repo: ChatRepository;

    beforeEach(async () => {
      repo = new ChatRepository();
      // B and C share a millisecond; A is earlier. Ids order b < c.
      await repo.create(msg({ id: 'a', createdAt: '2026-08-05T04:00:00.000Z' }));
      await repo.create(msg({ id: 'b', createdAt: '2026-08-05T04:00:01.000Z' }));
      await repo.create(msg({ id: 'c', createdAt: '2026-08-05T04:00:01.000Z' }));
    });

    itInOrg('does not drop a same-millisecond message past the cursor', async () => {
      const afterB = cursorOf({ createdAt: '2026-08-05T04:00:01.000Z', id: 'b' });
      const rows = await repo.listThread(KEY, afterB);
      expect(rows.map((m) => m.id)).toEqual(['c']);
    });

    itInOrg('does not re-deliver the message the cursor points at', async () => {
      const afterA = cursorOf({ createdAt: '2026-08-05T04:00:00.000Z', id: 'a' });
      const rows = await repo.listThread(KEY, afterA);
      expect(rows.map((m) => m.id)).toEqual(['b', 'c']);
    });

    itInOrg('keeps legacy bare-ISO cursors strictly exclusive of the instant', async () => {
      const rows = await repo.listThread(KEY, '2026-08-05T04:00:01.000Z');
      expect(rows).toEqual([]);
    });
  });

  describe('channel posting through the door', () => {
    let repo: ChatRepository;
    let access: jest.Mocked<Pick<ThreadAccess, 'assertCanAccess'>>;
    let svc: ChatService;

    beforeEach(() => {
      repo = new ChatRepository();
      access = { assertCanAccess: jest.fn(async () => undefined) } as never;
      svc = new ChatService(
        repo,
        {} as TasksService,
        access as never,
        stubTeams,
        stubUsers,
        bus,
        new EventEmitter2(),
      );
    });

    itInOrg('stores a channel post with no recipient and the channel kind', async () => {
      const posted = await svc.postToThread('u-1', KEY, '  hello  ');
      expect(access.assertCanAccess).toHaveBeenCalledWith('u-1', KEY, undefined);
      expect(posted.toId).toBeNull();
      expect(posted.threadKind).toBe('channel');
      expect(posted.text).toBe('hello');
      const back = await repo.listThread(KEY);
      expect(back.map((m) => m.id)).toEqual([posted.id]);
    });

    itInOrg('never writes when the door refuses', async () => {
      access.assertCanAccess.mockRejectedValueOnce(new ForbiddenException());
      await expect(svc.postToThread('u-1', KEY, 'hi')).rejects.toBeInstanceOf(ForbiddenException);
      expect(await repo.listThread(KEY)).toEqual([]);
    });

    itInOrg('keeps channel posts out of the DM inbox', async () => {
      await svc.postToThread('u-1', KEY, 'hi');
      expect(await repo.listInvolving('u-1')).toEqual([]);
    });
  });

  /**
   * Channel messages carry the author's name/photo ONLY when the reader's
   * directory can't supply them. Stamping teammates would repeat their avatar
   * once per message, and stamping someone hidden from peers would fail the
   * hideFromPeers control open in chat while the directory holds it closed.
   */
  describe('author identity stamps', () => {
    let repo: ChatRepository;
    let svc: ChatService;

    beforeEach(async () => {
      repo = new ChatRepository();
      const access = { assertCanAccess: jest.fn(async () => undefined) };
      const teams = { listTeammateIds: async () => new Set(['u-1', 'mate']) } as never;
      const users = {
        findByIdOrNull: async () => null,
        listHiddenFromPeers: async () => new Set(['ghost']),
        findManyByIds: async (ids: string[]) =>
          new Map(
            ids.map((id) => [
              id,
              { id, email: `${id}@b.com`, name: id.toUpperCase(), avatarDataUrl: `data:${id}` },
            ]),
          ),
      } as never;
      svc = new ChatService(
        repo,
        {} as TasksService,
        access as never,
        teams,
        users,
        bus,
        new EventEmitter2(),
      );
      await repo.create(
        msg({ id: 'm1', fromId: 'outsider', createdAt: '2026-08-05T04:00:00.000Z' }),
      );
      await repo.create(msg({ id: 'm2', fromId: 'mate', createdAt: '2026-08-05T04:00:01.000Z' }));
      await repo.create(msg({ id: 'm3', fromId: 'ghost', createdAt: '2026-08-05T04:00:02.000Z' }));
    });

    itInOrg('stamps only authors outside the directory, never hidden ones', async () => {
      const rows = await svc.readThread('u-1', KEY);
      const by = new Map(rows.map((m) => [m.fromId, m]));
      expect(by.get('outsider')?.fromName).toBe('OUTSIDER');
      expect(by.get('outsider')?.fromAvatarUrl).toBe('data:outsider');
      expect(by.get('mate')?.fromName).toBeUndefined();
      expect(by.get('mate')?.fromAvatarUrl).toBeUndefined();
      expect(by.get('ghost')?.fromName).toBeUndefined();
      expect(by.get('ghost')?.fromAvatarUrl).toBeUndefined();
    });
  });

  describe('directory people', () => {
    itInOrg('drops removed and deactivated members, however the staffing looks', async () => {
      const repo = new ChatRepository();
      const access = {
        assertCanAccess: jest.fn(async () => undefined),
        listChannelsFor: async () => [],
        lastWorkByMember: async () => new Map(),
      };
      const teams = {
        listTeammateIds: async () => new Set(['u-1', 'mate', 'removed', 'gone']),
      } as never;
      const users = {
        findByIdOrNull: async () => null,
        findManyByIds: async (ids: string[]) =>
          new Map(
            ids.map((id) => [
              id,
              {
                id,
                email: `${id}@b.com`,
                name: id.toUpperCase(),
                status: id === 'removed' ? 'pending' : id === 'gone' ? 'deactivated' : 'active',
              },
            ]),
          ),
      } as never;
      const svc = new ChatService(
        repo,
        {} as TasksService,
        access as never,
        teams,
        users,
        bus,
        new EventEmitter2(),
      );

      const dir = await svc.directory('u-1');

      expect(dir.people.map((p) => p.userId)).toEqual(['mate']);
    });
  });

  describe('inbox and read cursor', () => {
    let repo: ChatRepository;
    let svc: ChatService;

    beforeEach(() => {
      repo = new ChatRepository();
      const access = { assertCanAccess: jest.fn(async () => undefined) };
      svc = new ChatService(
        repo,
        {} as TasksService,
        access as never,
        stubTeams,
        stubUsers,
        bus,
        new EventEmitter2(),
      );
    });

    itInOrg('a DM lands in BOTH participants inboxes from one send', async () => {
      await svc.send('a', 'b', 'hello');
      expect((await svc.inbox('a')).map((r) => r.threadKey)).toEqual(['a|b']);
      expect((await svc.inbox('b')).map((r) => r.threadKey)).toEqual(['a|b']);
    });

    itInOrg('marks the recipient unread and the sender read', async () => {
      await svc.send('a', 'b', 'hello');
      expect((await svc.inbox('b'))[0].unread).toBe(true);
      expect((await svc.inbox('a'))[0].unread).toBe(false);
    });

    itInOrg('clears unread once the reader moves their cursor', async () => {
      await svc.send('a', 'b', 'hello');
      await svc.markThreadRead('b', 'a|b');
      expect((await svc.inbox('b'))[0].unread).toBe(false);
    });

    itInOrg('goes unread again when a newer message arrives after the cursor', async () => {
      await svc.send('a', 'b', 'one');
      await svc.markThreadRead('b', 'a|b');
      await svc.send('a', 'b', 'two');
      expect((await svc.inbox('b'))[0].unread).toBe(true);
    });

    itInOrg('carries kind, preview and the DM peer on each row', async () => {
      await svc.send('a', 'b', 'older');
      await svc.postToThread('a', KEY, 'newest');
      const rows = await svc.inbox('a');
      const channel = rows.find((r) => r.threadKey === KEY);
      expect(channel?.threadKind).toBe('channel');
      expect(channel?.preview).toBe('newest');
      const dm = rows.find((r) => r.threadKind === 'dm');
      expect(dm?.peerId).toBe('b');
    });

    itInOrg('sorts newest first', async () => {
      await svc.send('a', 'b', 'older');
      await svc.postToThread('a', KEY, 'newer');
      // Push the channel thread clearly ahead so the assertion tests time, not
      // the same-millisecond tiebreak.
      const [channel] = await repo.getThreads([KEY]);
      await repo.upsertThread({ ...channel, lastMessageAt: '2099-01-01T00:00:00.000Z' });
      const rows = await svc.inbox('a');
      expect(rows.map((r) => r.threadKey)).toEqual([KEY, 'a|b']);
    });

    itInOrg('orders deterministically when two threads share a millisecond', async () => {
      await svc.send('a', 'b', 'one');
      await svc.postToThread('a', KEY, 'two');
      const [dm] = await repo.getThreads(['a|b']);
      const [ch] = await repo.getThreads([KEY]);
      const same = '2030-01-01T00:00:00.000Z';
      await repo.upsertThread({ ...dm, lastMessageAt: same });
      await repo.upsertThread({ ...ch, lastMessageAt: same });
      const first = (await svc.inbox('a')).map((r) => r.threadKey);
      const second = (await svc.inbox('a')).map((r) => r.threadKey);
      expect(first).toEqual(second);
    });

    itInOrg('reads the inbox from memberships only — never a message scan', async () => {
      await svc.send('a', 'b', 'hello');
      const scan = jest.spyOn(repo, 'listInvolving');
      await svc.inbox('a');
      expect(scan).not.toHaveBeenCalled();
    });
  });

  describe('regressions found in review', () => {
    let repo: ChatRepository;
    let access: jest.Mocked<Pick<ThreadAccess, 'assertCanAccess'>>;
    let svc: ChatService;

    beforeEach(() => {
      repo = new ChatRepository();
      access = { assertCanAccess: jest.fn(async () => undefined) } as never;
      svc = new ChatService(
        repo,
        {} as TasksService,
        access as never,
        stubTeams,
        stubUsers,
        bus,
        new EventEmitter2(),
      );
    });

    itInOrg(
      'a membership is not a grant — the inbox drops threads the door now refuses',
      async () => {
        // Someone demoted out of a channel keeps their membership row; without a
        // live re-check they would keep receiving previews of it forever.
        await svc.postToThread('u-1', 'channel:managers', 'roster changes');
        expect((await svc.inbox('u-1')).map((r) => r.threadKey)).toEqual(['channel:managers']);

        access.assertCanAccess.mockRejectedValue(new ForbiddenException());
        expect(await svc.inbox('u-1')).toEqual([]);
      },
    );

    itInOrg('an unsorted DM key cannot open a shadow thread', async () => {
      await svc.send('a', 'b', 'first');
      await svc.postToThread('b', 'b|a', 'second');
      const rows = await svc.inbox('a');
      expect(rows.map((r) => r.threadKey)).toEqual(['a|b']);
      // Both live in the canonical thread. Order between two messages sharing a
      // millisecond is arbitrary by design, so assert membership, not sequence.
      expect((await repo.listThread('a|b')).map((m) => m.text).sort()).toEqual(['first', 'second']);
      expect(await repo.listThread('b|a')).toEqual([]);
    });

    itInOrg('a burst larger than the page is delivered oldest-first, never skipped', async () => {
      // The bug: DESC+LIMIT past a cursor returns the NEWEST page and strands
      // everything between the cursor and it — silent, permanent loss.
      const base = Date.parse('2026-08-05T00:00:00.000Z');
      for (let i = 0; i < 150; i++) {
        await repo.create(
          msg({
            id: `m${String(i).padStart(3, '0')}`,
            createdAt: new Date(base + i).toISOString(),
          }),
        );
      }
      const page = await repo.listThread(
        KEY,
        cursorOf({ createdAt: new Date(base).toISOString(), id: 'm000' }),
      );
      expect(page).toHaveLength(100);
      expect(page[0].id).toBe('m001');
      expect(page[99].id).toBe('m100');
    });

    itInOrg('a channel message can be promoted to a task by anyone in the thread', async () => {
      const tasks = { createTask: jest.fn(async () => ({ id: 't-1' })) };
      const s = new ChatService(
        repo,
        tasks as never,
        access as never,
        stubTeams,
        stubUsers,
        bus,
        new EventEmitter2(),
      );
      const posted = await s.postToThread('author', KEY, 'I will fix the build');
      const res = await s.convertToTask('a-manager', posted.id);
      expect(res.taskId).toBe('t-1');
    });
  });
});

describe('session threads — the conversation about a session', () => {
  const OWNER = 'owner-1';
  const SKEY = 'session:owner-1:sess-9';
  let repo: ChatRepository;
  let svc: ChatService;
  let events: EventEmitter2;

  beforeEach(() => {
    repo = new ChatRepository();
    events = new EventEmitter2();
    const access = { assertCanAccess: jest.fn(async () => undefined) };
    svc = new ChatService(
      repo,
      {} as TasksService,
      access as never,
      stubTeams,
      stubUsers,
      new InProcessChatStreamBus(),
      events,
    );
  });

  itInOrg("a reply lands the thread in the OWNER's inbox and emits session_reply", async () => {
    const emitted: unknown[] = [];
    events.on('chat.session-reply', (e) => emitted.push(e));
    await svc.postToThread('peer-1', SKEY, 'nice fix');
    const membership = await repo.findMembership(OWNER, SKEY);
    expect(membership).not.toBeNull();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      threadKey: SKEY,
      sessionId: 'sess-9',
      ownerId: OWNER,
      fromId: 'peer-1',
    });
  });

  itInOrg('the owner talking in their own thread is not news', async () => {
    const emitted: unknown[] = [];
    events.on('chat.session-reply', (e) => emitted.push(e));
    await svc.postToThread(OWNER, SKEY, 'context for whoever reads this');
    expect(emitted).toHaveLength(0);
  });

  itInOrg('retiring a session thread removes every trace', async () => {
    await svc.postToThread('peer-1', SKEY, 'first');
    await svc.postToThread(OWNER, SKEY, 'second');
    await repo.deleteThreadCascade(SKEY);
    expect(await repo.listThread(SKEY)).toHaveLength(0);
    expect(await repo.findMembership(OWNER, SKEY)).toBeNull();
    expect(await repo.findMembership('peer-1', SKEY)).toBeNull();
  });
});

describe('members panel — mapping and hygiene', () => {
  const build = (
    rows: Array<{ userId: string; role?: OrgRole }>,
    users: Array<{
      id: string;
      status: string;
      name?: string;
      email?: string;
      avatarDataUrl?: string;
    }>,
  ): ChatService => {
    const access = {
      assertCanAccess: jest.fn(async () => undefined),
      listChannelMemberIds: jest.fn(async () => rows),
    } as never;
    const usersById = new Map(users.map((u) => [u.id, u]));
    const usersSvc = { findManyByIds: async () => usersById } as never;
    return new ChatService(
      new ChatRepository(),
      {} as TasksService,
      access,
      stubTeams,
      usersSvc,
      bus,
      new EventEmitter2(),
    );
  };

  itInOrg('drops pending/deactivated, sorts by name, carries avatar and role', async () => {
    const svc = build(
      [
        { userId: 'a', role: 'owner' },
        { userId: 'b', role: 'member' },
        { userId: 'pending', role: 'member' },
        { userId: 'gone', role: 'member' },
      ],
      [
        { id: 'a', status: 'active', name: 'Zoe', avatarDataUrl: 'data:image/png;base64,zzz' },
        { id: 'b', status: 'active', name: 'Amir' },
        { id: 'pending', status: 'pending', name: 'Nope' },
        { id: 'gone', status: 'deactivated', name: 'Ghost' },
      ],
    );
    const out = await svc.members('actor', KEY);
    expect(out.map((m) => m.userId)).toEqual(['b', 'a']); // Amir before Zoe
    expect(out.find((m) => m.userId === 'a')).toMatchObject({
      name: 'Zoe',
      role: 'owner',
      avatarUrl: 'data:image/png;base64,zzz',
    });
    expect(out.find((m) => m.userId === 'b')).not.toHaveProperty('avatarUrl');
  });

  itInOrg('names fall back email → "Someone"', async () => {
    const svc = build(
      [{ userId: 'e' }, { userId: 'n' }],
      [
        { id: 'e', status: 'active', email: 'e@x.co' },
        { id: 'n', status: 'active' },
      ],
    );
    const out = await svc.members('actor', KEY);
    expect(out.find((m) => m.userId === 'e')?.name).toBe('e@x.co');
    expect(out.find((m) => m.userId === 'n')?.name).toBe('Someone');
  });

  itInOrg('refuses through the door before listing — a non-member learns no roster', async () => {
    const access = {
      assertCanAccess: jest.fn(async () => {
        throw new ForbiddenException();
      }),
      listChannelMemberIds: jest.fn(async () => []),
    } as never;
    const svc = new ChatService(
      new ChatRepository(),
      {} as TasksService,
      access,
      stubTeams,
      stubUsers,
      bus,
      new EventEmitter2(),
    );
    await expect(svc.members('actor', KEY)).rejects.toBeInstanceOf(ForbiddenException);
    expect(
      (access as unknown as { listChannelMemberIds: jest.Mock }).listChannelMemberIds,
    ).not.toHaveBeenCalled();
  });
});
