import { beforeEach, describe, expect, it } from '@jest/globals';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import type { UnblockMatchedEvent } from '../ropeteam/ropeteam.events.js';
import type { TasksService } from '../tasks/tasks.service.js';
import { InProcessChatStreamBus } from './chat-stream.bus.js';
import { ChatRepository } from './chat.repository.js';
import { ChatService } from './chat.service.js';
import { ROPETEAM_AGENT, threadKeyFor } from './chat.types.js';
import type { ThreadAccess } from './thread-access.js';
import { UnblockAgentService } from './unblock-agent.service.js';

const TEST_ORG = 'org-test';
const itInOrg = (name: string, fn: () => Promise<void>): void =>
  it(name, () => runInOrg({ orgId: TEST_ORG, userId: 'u-1', role: 'member' as OrgRole }, fn));

const evt = (over: Partial<UnblockMatchedEvent> = {}): UnblockMatchedEvent => ({
  orgId: TEST_ORG,
  windowFrom: '2026-08-10T00:00:00.000Z',
  matches: over.matches ?? [
    {
      blockedId: 'u-1',
      solverId: 'u-2',
      solverTitle: 'Shipped the redis store',
      project: 'atlas-api',
    },
  ],
});

describe('the unblock agent', () => {
  let repo: ChatRepository;
  let chat: ChatService;
  let listener: UnblockAgentService;

  beforeEach(() => {
    repo = new ChatRepository();
    const users = {
      findByIdOrNull: async () => null,
      findManyByIds: async (ids: string[]) =>
        new Map(ids.map((id) => [id, { id, name: `Name of ${id}`, email: '' }])),
      listHiddenFromPeers: async () => new Set<string>(),
    } as never;
    const teams = { listTeammateIds: async () => new Set<string>() } as never;
    const access = { assertCanAccess: async () => undefined } as never as ThreadAccess;
    chat = new ChatService(
      repo,
      {} as TasksService,
      access,
      teams,
      users,
      new InProcessChatStreamBus(),
      new EventEmitter2(),
    );
    listener = new UnblockAgentService(chat, repo, users);
  });

  itInOrg('DMs the stuck member, naming the solver and what they shipped', async () => {
    expect(await listener.suggest(evt())).toBe(1);
    const rows = await repo.listThread(threadKeyFor(ROPETEAM_AGENT, 'u-1'));
    expect(rows).toHaveLength(1);
    expect(rows[0].fromId).toBe(ROPETEAM_AGENT);
    expect(rows[0].toId).toBe('u-1');
    expect(rows[0].text).toContain('Name of u-2');
    expect(rows[0].text).toContain('Shipped the redis store');
    expect(rows[0].text).toContain('atlas-api');
  });

  itInOrg('never DMs the same pair twice for one window', async () => {
    expect(await listener.suggest(evt())).toBe(1);
    expect(await listener.suggest(evt())).toBe(0);
    expect(await repo.listThread(threadKeyFor(ROPETEAM_AGENT, 'u-1'))).toHaveLength(1);
  });

  itInOrg('one DM per window even when the solver changes', async () => {
    expect(await listener.suggest(evt())).toBe(1);
    expect(
      await listener.suggest(
        evt({
          matches: [
            {
              blockedId: 'u-1',
              solverId: 'u-3',
              solverTitle: 'Shipped the other thing',
              project: 'atlas-web',
            },
          ],
        }),
      ),
    ).toBe(0);
    expect(await repo.listThread(threadKeyFor(ROPETEAM_AGENT, 'u-1'))).toHaveLength(1);
  });

  itInOrg('a failed send releases the claim so the next digest retries', async () => {
    const boom = new UnblockAgentService(
      {
        dmAsAgent: async () => {
          throw new Error('socket hiccup');
        },
      } as never as ChatService,
      repo,
      {
        findManyByIds: async (ids: string[]) =>
          new Map(ids.map((id) => [id, { id, name: id, email: '' }])),
      } as never,
    );
    expect(await boom.suggest(evt())).toBe(0);
    // Claim cleared — the real listener now gets through.
    expect(await listener.suggest(evt())).toBe(1);
  });

  itInOrg('quiet by design — the suggestion never lights the unread dot', async () => {
    await listener.suggest(evt());
    const inbox = await chat.inbox('u-1');
    const dm = inbox.find((r) => r.threadKind === 'dm' && r.peerId === ROPETEAM_AGENT);
    expect(dm).toBeDefined();
    expect(dm!.unread).toBe(false);
  });

  itInOrg('does nothing with an empty match set', async () => {
    expect(await listener.suggest(evt({ matches: [] }))).toBe(0);
  });
});
