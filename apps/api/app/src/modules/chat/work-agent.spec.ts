import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import type { TasksService } from '../tasks/tasks.service.js';
import { InProcessChatStreamBus } from './chat-stream.bus.js';
import { ChatRepository } from './chat.repository.js';
import { ChatService } from './chat.service.js';
import { projectChannelKey, ROPETEAM_AGENT, threadKeyFor } from './chat.types.js';
import type { ThreadAccess } from './thread-access.js';
import { WorkAgentListener } from './work-agent.listener.js';

/**
 * The project-room agents: quiet, idempotent, and blind to hidden members.
 * These pin the P5 hard rules — agent posts never badge, an announce key
 * posts once whatever emits twice, and a hideFromPeers member's name never
 * lands in a room post.
 */
const TEST_ORG = 'org-test';
const ROOM = projectChannelKey(TEST_ORG, 'atlas-api');

const itInOrg = (name: string, fn: () => Promise<void>): void =>
  it(name, () => runInOrg({ orgId: TEST_ORG, userId: 'u-1', role: 'member' as OrgRole }, fn));

describe('the project-room agents', () => {
  let repo: ChatRepository;
  let chat: ChatService;
  let listener: WorkAgentListener;
  let hidden: Set<string>;
  let visibleToAll: jest.Mock;

  beforeEach(() => {
    repo = new ChatRepository();
    hidden = new Set<string>();
    visibleToAll = jest.fn(async () => true);
    const users = {
      findByIdOrNull: async () => null,
      findManyByIds: async (ids: string[]) =>
        new Map(ids.map((id) => [id, { id, name: `Name of ${id}`, email: '' }])),
      listHiddenFromPeers: async () => hidden,
    } as never;
    const teams = { listTeammateIds: async () => new Set<string>(), visibleToAll } as never;
    const access = {
      assertCanAccess: jest.fn(async () => undefined),
      listChannelsFor: async () => [],
      lastWorkByMember: async () => new Map<string, string>(),
    } as never as ThreadAccess;
    chat = new ChatService(
      repo,
      {} as TasksService,
      access as never,
      teams,
      users,
      new InProcessChatStreamBus(),
      new EventEmitter2(),
    );
    listener = new WorkAgentListener(chat, repo, users, teams);
  });

  itInOrg('a collision posts once per pair per week, as the agent', async () => {
    const evt = {
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      windowFrom: '2026-08-10T00:00:00.000Z',
      pairs: [{ a: 'u-1', b: 'u-2', sharedDirs: ['src/auth'] }],
    };
    // One room post plus a private heads-up to each of the two it names.
    expect(await listener.headsUp(evt)).toBe(3);
    expect(await listener.headsUp(evt)).toBe(0);
    const rows = await repo.listThread(ROOM);
    expect(rows).toHaveLength(1);
    expect(rows[0].fromId).toBe(ROPETEAM_AGENT);
    expect(rows[0].text).toContain('Name of u-1');
    expect(rows[0].text).toContain('src/auth');
  });

  itInOrg('a collision DMs each of the two it names, once, phrased to them', async () => {
    const evt = {
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      windowFrom: '2026-08-10T00:00:00.000Z',
      pairs: [{ a: 'u-1', b: 'u-2', sharedDirs: ['src/auth'] }],
    };
    await listener.headsUp(evt);
    const toA = await repo.listThread(threadKeyFor(ROPETEAM_AGENT, 'u-1'));
    const toB = await repo.listThread(threadKeyFor(ROPETEAM_AGENT, 'u-2'));
    expect(toA).toHaveLength(1);
    expect(toA[0].fromId).toBe(ROPETEAM_AGENT);
    expect(toA[0].toId).toBe('u-1');
    expect(toA[0].text).toContain('you and Name of u-2');
    expect(toB[0].text).toContain('you and Name of u-1');
    // Re-offered: neither person is DM'd twice.
    await listener.headsUp(evt);
    expect(await repo.listThread(threadKeyFor(ROPETEAM_AGENT, 'u-1'))).toHaveLength(1);
  });

  itInOrg('a collision DM reaches the recipient inbox and directory as Ropeteam', async () => {
    await listener.headsUp({
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      windowFrom: '2026-08-10T00:00:00.000Z',
      pairs: [{ a: 'u-1', b: 'u-2', sharedDirs: ['src/auth'] }],
    });
    const inbox = await chat.inbox('u-1');
    const dm = inbox.find((r) => r.threadKind === 'dm' && r.peerId === ROPETEAM_AGENT);
    expect(dm).toBeDefined();
    // Quiet by design — an agent tail never lights the dot.
    expect(dm!.unread).toBe(false);
    const dir = await chat.directory('u-1');
    expect(dir.people.some((p) => p.userId === ROPETEAM_AGENT && p.name === 'Ropeteam')).toBe(true);
  });

  itInOrg('a hidden member in the pair blocks the DMs too, not just the room', async () => {
    hidden.add('u-2');
    await listener.headsUp({
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      windowFrom: '2026-08-10T00:00:00.000Z',
      pairs: [{ a: 'u-1', b: 'u-2', sharedDirs: ['src/auth'] }],
    });
    expect(await repo.listThread(threadKeyFor(ROPETEAM_AGENT, 'u-1'))).toEqual([]);
    expect(await repo.listThread(threadKeyFor(ROPETEAM_AGENT, 'u-2'))).toEqual([]);
  });

  itInOrg('a pair naming a hidden member never surfaces', async () => {
    hidden.add('u-2');
    const posted = await listener.headsUp({
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      windowFrom: '2026-08-10T00:00:00.000Z',
      pairs: [{ a: 'u-1', b: 'u-2', sharedDirs: ['src/auth'] }],
    });
    expect(posted).toBe(0);
    expect(await repo.listThread(ROOM)).toEqual([]);
  });

  itInOrg("a blocker relays the member's own words, once", async () => {
    const evt = {
      orgId: TEST_ORG,
      memberId: 'u-3',
      projectKey: 'atlas-api',
      ts: '2026-08-12T09:00:00.000Z',
      text: 'waiting on the staging database',
    };
    expect(await listener.relayBlocker(evt)).toBe(true);
    expect(await listener.relayBlocker(evt)).toBe(false);
    const rows = await repo.listThread(ROOM);
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toContain('waiting on the staging database');
    expect(rows[0].text).toContain('Name of u-3');
  });

  itInOrg('the same words re-timestamped the same day post once', async () => {
    // The save_checkin tool and the desktop's recap fallback record one spoken
    // blocker minutes apart — the claim keys on day + text, never the ts.
    const evt = {
      orgId: TEST_ORG,
      memberId: 'u-3',
      projectKey: 'atlas-api',
      ts: '2026-08-12T09:00:00.000Z',
      text: 'waiting on the staging database',
    };
    expect(await listener.relayBlocker(evt)).toBe(true);
    expect(await listener.relayBlocker({ ...evt, ts: '2026-08-12T09:03:00.000Z' })).toBe(false);
    expect(await repo.listThread(ROOM)).toHaveLength(1);
  });

  itInOrg('a name part of the room cannot see never lands in a post', async () => {
    // The audience rule: a stored post cannot scope per reader, so a member
    // is named only when the whole active roster could open their cards.
    visibleToAll.mockImplementation(async (...args: unknown[]) => args[1] !== 'u-2');
    const posted = await listener.headsUp({
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      windowFrom: '2026-08-10T00:00:00.000Z',
      pairs: [{ a: 'u-1', b: 'u-2', sharedDirs: ['src/auth'] }],
    });
    expect(posted).toBe(0);
    expect(await repo.listThread(ROOM)).toEqual([]);
  });

  itInOrg('a hidden member’s blocker stays out of the room', async () => {
    hidden.add('u-3');
    const posted = await listener.relayBlocker({
      orgId: TEST_ORG,
      memberId: 'u-3',
      projectKey: 'atlas-api',
      ts: '2026-08-12T09:00:00.000Z',
      text: 'stuck',
    });
    expect(posted).toBe(false);
    expect(await repo.listThread(ROOM)).toEqual([]);
  });

  itInOrg('a recap posts once per project per day', async () => {
    const evt = {
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      day: '2026-08-11',
      text: '**Yesterday in atlas-api** — things moved.',
    };
    expect(await listener.postRecap(evt)).toBe(true);
    expect(await listener.postRecap(evt)).toBe(false);
    expect(await repo.listThread(ROOM)).toHaveLength(1);
  });

  itInOrg('a doc revision announces once per (project, kind, rev), naming no one', async () => {
    const evt = {
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      projectName: 'atlas-api',
      kind: 'prd' as const,
      rev: 3,
      note: 'Scoped the retry queue out of v1',
    };
    expect(await listener.announceDoc(evt)).toBe(true);
    expect(await listener.announceDoc(evt)).toBe(false);
    const rows = await repo.listThread(ROOM);
    expect(rows).toHaveLength(1);
    expect(rows[0].fromId).toBe(ROPETEAM_AGENT);
    expect(rows[0].text).toContain('PRD updated');
    expect(rows[0].text).toContain('rev 3');
    // The next revision is its own announcement.
    expect(await listener.announceDoc({ ...evt, rev: 4 })).toBe(true);
  });

  itInOrg('a failed post releases its claim so the next event retries', async () => {
    const boom = jest.spyOn(chat, 'postAsAgent').mockRejectedValueOnce(new Error('socket hiccup'));
    const evt = {
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      day: '2026-08-11',
      text: 'recap',
    };
    expect(await listener.postRecap(evt)).toBe(false);
    boom.mockRestore();
    expect(await listener.postRecap(evt)).toBe(true);
  });

  itInOrg('agent posts never light the unread dot — quiet by design', async () => {
    // A membership row is what gives a reader an inbox row at all.
    await chat.markThreadRead('u-9', ROOM);
    await listener.postRecap({
      orgId: TEST_ORG,
      projectKey: 'atlas-api',
      day: '2026-08-11',
      text: 'recap',
    });
    const rows = await chat.inbox('u-9');
    const room = rows.find((r) => r.threadKey === ROOM);
    expect(room).toBeDefined();
    expect(room!.unread).toBe(false);
    // A human post right after DOES light it — quiet is for agents only.
    await chat.postToThread('u-1', ROOM, 'real talk');
    const again = await chat.inbox('u-9');
    expect(again.find((r) => r.threadKey === ROOM)!.unread).toBe(true);
  });

  itInOrg('the agent may speak in a project room, but never in another org’s', async () => {
    await expect(chat.postAsAgent('some-other-org', ROOM, 'hi')).rejects.toThrow(/does not belong/);
  });
});
