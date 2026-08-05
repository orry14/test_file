import { describe, expect, it, jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import type { Response } from 'express';
import { InProcessChatStreamBus } from './chat-stream.bus.js';
import { ChatStreamRegistry } from './chat-stream.registry.js';
import type { ThreadAccess } from './thread-access.js';

const ORG = 'org-a';
const OTHER = 'org-b';

/** A response that records the frames written to it. */
const fakeRes = (): Response & { frames: string[] } => {
  const frames: string[] = [];
  return { frames, write: (c: string) => frames.push(c), end: () => {} } as never;
};

const eventsIn = (res: { frames: string[] }): string[] =>
  res.frames.filter((f) => f.startsWith('event:')).map((f) => f.split('\n')[0].slice(7).trim());

const setup = (verdict: (userId: string, threadKey: string) => boolean) => {
  const bus = new InProcessChatStreamBus();
  const access = {
    assertCanAccess: jest.fn(async (userId: string, threadKey: string) => {
      if (!verdict(userId, threadKey)) throw new ForbiddenException('no');
    }),
  } as unknown as ThreadAccess;
  const registry = new ChatStreamRegistry(bus, access);
  registry.onModuleInit();
  return { bus, access, registry };
};

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('chat stream — delivery is gated, not merely routed', () => {
  it('delivers a message to a subscriber the door still admits', async () => {
    const { bus, registry } = setup(() => true);
    const res = fakeRes();
    registry.add({ userId: 'u-1', orgId: ORG, res });

    bus.publish({ orgId: ORG, threadKey: 't-1', kind: 'message', message: { id: 'm1' } as never });
    await flush();

    expect(eventsIn(res)).toEqual(['message']);
  });

  it('NEVER crosses tenants, even for an identical thread key', async () => {
    // Reserved channel keys used to be global strings, so `channel:org` named
    // every org's #general at once. Fan-out gates on the event's org before the
    // door even runs — two independent barriers, because this is the failure
    // that would put one customer's messages on another customer's screen.
    const { bus, registry } = setup(() => true);
    const mine = fakeRes();
    const theirs = fakeRes();
    registry.add({ userId: 'u-1', orgId: ORG, res: mine });
    registry.add({ userId: 'u-2', orgId: OTHER, res: theirs });

    bus.publish({ orgId: ORG, threadKey: 'channel:x', kind: 'message', message: {} as never });
    await flush();

    expect(eventsIn(mine)).toEqual(['message']);
    expect(eventsIn(theirs)).toEqual([]);
  });

  it('re-checks the door on EVERY event, so revoked access stops mid-stream', async () => {
    // The whole reason the door is not cached at subscribe: a stream outlives
    // the access that opened it. Someone demoted out of a channel must stop
    // receiving it immediately, not at their next reconnect.
    let admitted = true;
    const { bus, registry, access } = setup(() => admitted);
    const res = fakeRes();
    registry.add({ userId: 'u-1', orgId: ORG, res });

    bus.publish({ orgId: ORG, threadKey: 'channel:x', kind: 'message', message: {} as never });
    await flush();
    expect(eventsIn(res)).toEqual(['message']);

    admitted = false; // demoted, removed from the team, role changed
    bus.publish({ orgId: ORG, threadKey: 'channel:x', kind: 'message', message: {} as never });
    await flush();

    expect(eventsIn(res)).toEqual(['message']);
    expect(access.assertCanAccess).toHaveBeenCalledTimes(2);
  });

  it('does not echo a typing signal back to the person typing', async () => {
    const { bus, registry } = setup(() => true);
    const mine = fakeRes();
    const peer = fakeRes();
    registry.add({ userId: 'u-1', orgId: ORG, res: mine });
    registry.add({ userId: 'u-2', orgId: ORG, res: peer });

    bus.publish({ orgId: ORG, threadKey: 't-1', kind: 'typing', userId: 'u-1' });
    await flush();

    expect(eventsIn(mine)).toEqual([]);
    expect(eventsIn(peer)).toEqual(['typing']);
  });

  it('gates typing through the door too — it reveals who is in a thread', async () => {
    const { bus, registry } = setup(() => false);
    const res = fakeRes();
    registry.add({ userId: 'u-2', orgId: ORG, res });

    bus.publish({ orgId: ORG, threadKey: 'channel:secret', kind: 'typing', userId: 'u-1' });
    await flush();

    expect(eventsIn(res)).toEqual([]);
  });

  it('says goodbye on shutdown instead of dropping the socket', async () => {
    // A silent drop makes every client discover the loss at the same instant
    // and reconnect together.
    const { registry } = setup(() => true);
    const res = fakeRes();
    registry.add({ userId: 'u-1', orgId: ORG, res });

    registry.onModuleDestroy();

    expect(eventsIn(res)).toEqual(['bye']);
    expect(registry.size).toBe(0);
  });

  it('forgets a subscriber whose socket has gone', async () => {
    const { bus, registry } = setup(() => true);
    const dead = {
      write: () => {
        throw new Error('EPIPE');
      },
      end: () => {},
    } as never as Response;
    registry.add({ userId: 'u-1', orgId: ORG, res: dead });

    bus.publish({ orgId: ORG, threadKey: 't-1', kind: 'message', message: {} as never });
    await flush();

    expect(registry.size).toBe(0);
  });
});
