import { describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'fs';
import { ChatRepository } from './chat.repository.js';
import type { ChatService } from './chat.service.js';
import { DigestAgentService } from './digest-agent.service.js';
import { managersChannelKey } from './chat.types.js';

const ORG = 'org-a';

const build = (post?: () => Promise<unknown>) => {
  const chat = {
    postAsAgent: jest.fn(post ?? (async () => ({ id: 'm1' }))),
  } as unknown as ChatService;
  // A real repository: the guard is persisted now, so a stub that forgets
  // would test nothing. This one is in-memory but survives across calls,
  // which is exactly the property the old Map lacked across restarts.
  const repo = new ChatRepository();
  return { chat, repo, agent: new DigestAgentService(chat, repo) };
};

describe('the digest agent — an agent in the room, not a person', () => {
  it('announces a saved digest in the MANAGERS channel', async () => {
    // The digest is a manager artifact: announcing it in #general would publish
    // per-person summaries to the whole org.
    const { chat, agent } = build();

    await agent.announce(ORG, '2026-08-03', 'The team shipped four clean wins.');

    expect(chat.postAsAgent).toHaveBeenCalledTimes(1);
    const [orgId, threadKey, text] = (chat.postAsAgent as jest.Mock).mock.calls[0] as string[];
    expect(orgId).toBe(ORG);
    expect(threadKey).toBe(managersChannelKey(ORG));
    expect(text).toContain('The team shipped four clean wins.');
  });

  it('announces a given window only once', async () => {
    // Same failure shape as the weekly email going out twice.
    const { chat, agent } = build();

    await agent.announce(ORG, '2026-08-03', 'headline');
    await agent.announce(ORG, '2026-08-03', 'headline');

    expect(chat.postAsAgent).toHaveBeenCalledTimes(1);
  });

  it('announces again for a new window', async () => {
    const { chat, agent } = build();

    await agent.announce(ORG, '2026-08-03', 'week one');
    await agent.announce(ORG, '2026-08-10', 'week two');

    expect(chat.postAsAgent).toHaveBeenCalledTimes(2);
  });

  it('keeps each org to its own channel and its own guard', async () => {
    const { chat, agent } = build();

    await agent.announce(ORG, '2026-08-03', 'ours');
    await agent.announce('org-b', '2026-08-03', 'theirs');

    const calls = (chat.postAsAgent as jest.Mock).mock.calls as string[][];
    expect(calls.map((c) => c[1])).toEqual([managersChannelKey(ORG), managersChannelKey('org-b')]);
  });

  it('says nothing when there is no headline to carry', async () => {
    const { chat, agent } = build();

    await agent.announce(ORG, '2026-08-03', '   ');

    expect(chat.postAsAgent).not.toHaveBeenCalled();
  });

  it('never breaks the digest that produced it, and retries next time', async () => {
    // An agent that cannot speak is a missing message, not a failed digest.
    let fail = true;
    const { chat, agent } = build(async () => {
      if (fail) throw new Error('channel unavailable');
      return { id: 'm1' };
    });

    await expect(agent.announce(ORG, '2026-08-03', 'headline')).resolves.toBe(false);
    fail = false;
    // The window is NOT marked announced on failure, so the next digest retries.
    await expect(agent.announce(ORG, '2026-08-03', 'headline')).resolves.toBe(true);
    expect(chat.postAsAgent).toHaveBeenCalledTimes(2);
  });

  it('makes no model call — it can only carry what the server already computed', () => {
    // There is no shared model credential in this product: every model call
    // runs on the machine of whoever benefits. An agent that generated text
    // here would need a key this process is not supposed to have.
    // Comments stripped first: the prose here DISCUSSES generation, and a
    // string match on the doc block would fail for saying so.
    const src = readFileSync(new URL('./digest-agent.service.ts', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    for (const forbidden of ['LlmClient', 'anthropic', 'Anthropic', 'messages.create', 'fetch(']) {
      expect(`${forbidden}:${src.includes(forbidden)}`).toBe(`${forbidden}:false`);
    }
  });
});

describe('agent replies produced on a member machine', () => {
  it('refuses to speak in a thread the asking member cannot see', async () => {
    // Without this a signed device could aim the agent at any channel in its
    // org and read the reply — the agent as a periscope into a refused channel.
    const { ChatService: Svc } = await import('./chat.service.js');
    const denied = {
      assertCanAccess: jest.fn(async () => {
        throw new Error('forbidden');
      }),
    };
    const svc = Object.create(Svc.prototype) as InstanceType<typeof Svc>;
    Object.assign(svc, { access: denied, postAsAgent: jest.fn() });

    await expect(
      svc.replyAsAgentFor('u-1', 'channel:org-a:managers', 'the answer'),
    ).rejects.toThrow('forbidden');
    expect((svc as unknown as { postAsAgent: jest.Mock }).postAsAgent).not.toHaveBeenCalled();
  });
});

describe('the guard survives a restart', () => {
  it('a NEW agent instance does not re-announce a window already announced', async () => {
    // This is the bug: the guard was a Map in process memory, so every deploy
    // forgot it and the same week was announced again. Measured: three posts
    // of one digest on a day with eight deploys.
    const chat = {
      postAsAgent: jest.fn(async () => ({ id: 'm1' })),
    } as unknown as ChatService;
    const repo = new ChatRepository();

    await new DigestAgentService(chat, repo).announce(ORG, '2026-08-03', 'headline');
    // A redeploy: same storage, brand new service instance.
    await new DigestAgentService(chat, repo).announce(ORG, '2026-08-03', 'headline');

    expect(chat.postAsAgent).toHaveBeenCalledTimes(1);
  });
});
