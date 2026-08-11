import { describe, expect, it, jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import { InProcessChatStreamBus } from './chat-stream.bus.js';
import { ChatStreamRegistry } from './chat-stream.registry.js';
import type { ThreadAccess } from './thread-access.js';

const ORG = 'org-a';
const OTHER = 'org-b';

/** A client that records the events delivered to it. */
const fakeClient = () => {
  const got: string[] = [];
  return {
    got,
    emit: (event: string) => got.push(event),
    close: () => {},
  };
};

/** Presence is broadcast on every connect/disconnect; the tests assert content. */
const eventsIn = (c: { got: string[] }): string[] => c.got.filter((e) => e !== 'presence');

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
    const res = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: res.emit, close: res.close });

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
    const mine = fakeClient();
    const theirs = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: mine.emit, close: mine.close });
    registry.add({ userId: 'u-2', orgId: OTHER, emit: theirs.emit, close: theirs.close });

    bus.publish({ orgId: ORG, threadKey: 'channel:x', kind: 'message', message: {} as never });
    await flush();

    expect(eventsIn(mine)).toEqual(['message']);
    expect(eventsIn(theirs)).toEqual([]);
  });

  it('caches the door verdict briefly, then asks again', async () => {
    // The door is database work and runs per subscriber per event: one message
    // to a 50k-person channel would otherwise be 50k reads. The cache bounds
    // that WITHOUT parking a verdict on the connection — which is what would
    // let a demoted manager read a channel until they reconnected.
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    let admitted = true;
    const { bus, registry, access } = setup(() => admitted);
    const res = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: res.emit, close: res.close });

    bus.publish({ orgId: ORG, threadKey: 'channel:x', kind: 'message', message: {} as never });
    await flush();
    bus.publish({ orgId: ORG, threadKey: 'channel:x', kind: 'message', message: {} as never });
    await flush();
    // Two messages in the same instant cost ONE door check.
    expect(access.assertCanAccess).toHaveBeenCalledTimes(1);
    expect(eventsIn(res)).toEqual(['message', 'message']);

    // Access is revoked, and the clock moves past the cache window.
    admitted = false;
    now.mockReturnValue(1_000_000 + 5_001);
    bus.publish({ orgId: ORG, threadKey: 'channel:x', kind: 'message', message: {} as never });
    await flush();

    expect(access.assertCanAccess).toHaveBeenCalledTimes(2);
    expect(eventsIn(res)).toEqual(['message', 'message']); // nothing new delivered
    now.mockRestore();
  });

  it('caches per person AND per thread, never across either', async () => {
    // A verdict for one thread must not admit another, and one person's
    // verdict must never stand in for someone else's.
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(2_000_000);
    const { bus, registry, access } = setup((userId, threadKey) => threadKey === 'channel:ok');
    const a = fakeClient();
    const b = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: a.emit, close: a.close });
    registry.add({ userId: 'u-2', orgId: ORG, emit: b.emit, close: b.close });

    bus.publish({ orgId: ORG, threadKey: 'channel:ok', kind: 'message', message: {} as never });
    await flush();
    bus.publish({ orgId: ORG, threadKey: 'channel:no', kind: 'message', message: {} as never });
    await flush();

    // Two people x two threads = four distinct verdicts, none reused.
    expect(access.assertCanAccess).toHaveBeenCalledTimes(4);
    expect(eventsIn(a)).toEqual(['message']);
    expect(eventsIn(b)).toEqual(['message']);
    now.mockRestore();
  });

  it('delivers a read event to every same-org connection of its person, and nobody else', async () => {
    // A 'read' is addressed, not broadcast: it exists so the same person's
    // OTHER clients drop the unread dot. The thread door never runs — the
    // event belongs to its target — but the org gate still does: user ids are
    // global, DM thread keys collide across orgs two people share, and the
    // same human's session in another org must not have its dots cleared.
    const { bus, registry, access } = setup(() => false); // door would refuse everyone
    const laptop = fakeClient();
    const desktop = fakeClient();
    const otherOrg = fakeClient();
    const peer = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: laptop.emit, close: laptop.close });
    registry.add({ userId: 'u-1', orgId: ORG, emit: desktop.emit, close: desktop.close });
    registry.add({ userId: 'u-1', orgId: OTHER, emit: otherOrg.emit, close: otherOrg.close });
    registry.add({ userId: 'u-2', orgId: ORG, emit: peer.emit, close: peer.close });

    bus.publish({ orgId: ORG, threadKey: 't-1', kind: 'read', userId: 'u-1' });
    await flush();

    expect(eventsIn(laptop)).toEqual(['read']);
    expect(eventsIn(desktop)).toEqual(['read']);
    expect(eventsIn(otherOrg)).toEqual([]);
    expect(eventsIn(peer)).toEqual([]);
    expect(access.assertCanAccess).not.toHaveBeenCalled();
  });

  it('delivers a notification only to its recipient in its org, payload intact', async () => {
    const { bus, registry } = setup(() => false);
    const mine = fakeClient();
    const myOtherOrg = fakeClient();
    const theirs = fakeClient();
    const delivered: unknown[] = [];
    registry.add({
      userId: 'u-1',
      orgId: ORG,
      emit: (event, data) => {
        mine.emit(event);
        delivered.push(data);
      },
      close: mine.close,
    });
    registry.add({ userId: 'u-1', orgId: OTHER, emit: myOtherOrg.emit, close: myOtherOrg.close });
    registry.add({ userId: 'u-2', orgId: ORG, emit: theirs.emit, close: theirs.close });

    const notification = { id: 'n-1', recipientId: 'u-1', title: 'New action item' };
    bus.publish({ orgId: ORG, kind: 'notification', userId: 'u-1', notification });
    await flush();

    expect(eventsIn(mine)).toEqual(['notification']);
    // Rows are org-partitioned: the same human's other-org session cannot
    // read this row over REST, so the stream must not hand it over either.
    expect(eventsIn(myOtherOrg)).toEqual([]);
    expect(eventsIn(theirs)).toEqual([]);
    expect(delivered.filter((d) => (d as { notification?: unknown }).notification)).toEqual([
      { notification },
    ]);
  });

  it('does not echo a typing signal back to the person typing', async () => {
    const { bus, registry } = setup(() => true);
    const mine = fakeClient();
    const peer = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: mine.emit, close: mine.close });
    registry.add({ userId: 'u-2', orgId: ORG, emit: peer.emit, close: peer.close });

    bus.publish({ orgId: ORG, threadKey: 't-1', kind: 'typing', userId: 'u-1' });
    await flush();

    expect(eventsIn(mine)).toEqual([]);
    expect(eventsIn(peer)).toEqual(['typing']);
  });

  it('gates typing through the door too — it reveals who is in a thread', async () => {
    const { bus, registry } = setup(() => false);
    const res = fakeClient();
    registry.add({ userId: 'u-2', orgId: ORG, emit: res.emit, close: res.close });

    bus.publish({ orgId: ORG, threadKey: 'channel:secret', kind: 'typing', userId: 'u-1' });
    await flush();

    expect(eventsIn(res)).toEqual([]);
  });

  it('says goodbye on shutdown instead of dropping the socket', async () => {
    // A silent drop makes every client discover the loss at the same instant
    // and reconnect together.
    const { registry } = setup(() => true);
    const res = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: res.emit, close: res.close });

    registry.onModuleDestroy();

    expect(eventsIn(res)).toEqual(['bye']);
    expect(registry.size).toBe(0);
  });

  it('reports who is online, per org, from live connections only', async () => {
    // Presence is derived from connections — not from "the app is running",
    // which is how a laptop left open all weekend reads as active forever.
    const { registry } = setup(() => true);
    const a = fakeClient();
    const b = fakeClient();
    const other = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: a.emit });
    const leave = registry.add({ userId: 'u-2', orgId: ORG, emit: b.emit });
    registry.add({ userId: 'x-1', orgId: OTHER, emit: other.emit });

    expect(registry.onlineIn(ORG).sort()).toEqual(['u-1', 'u-2']);
    expect(registry.onlineIn(OTHER)).toEqual(['x-1']);

    leave();
    expect(registry.onlineIn(ORG)).toEqual(['u-1']);
  });

  it('counts a person once even with two windows open', async () => {
    const { registry } = setup(() => true);
    const one = fakeClient();
    const two = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: one.emit });
    const closeSecond = registry.add({ userId: 'u-1', orgId: ORG, emit: two.emit });

    expect(registry.onlineIn(ORG)).toEqual(['u-1']);
    // Closing one window must not report them offline while the other is open.
    closeSecond();
    expect(registry.onlineIn(ORG)).toEqual(['u-1']);
  });

  it('tells everyone in the org when presence changes, and nobody outside it', async () => {
    const { registry } = setup(() => true);
    const mine = fakeClient();
    const theirs = fakeClient();
    registry.add({ userId: 'u-1', orgId: ORG, emit: mine.emit });
    registry.add({ userId: 'x-1', orgId: OTHER, emit: theirs.emit });
    const before = theirs.got.length;

    registry.add({ userId: 'u-2', orgId: ORG, emit: fakeClient().emit });

    expect(mine.got.filter((e) => e === 'presence').length).toBeGreaterThan(1);
    expect(theirs.got.length).toBe(before);
  });

  it('forgets a subscriber whose socket has gone', async () => {
    const { bus, registry } = setup(() => true);
    registry.add({
      userId: 'u-1',
      orgId: ORG,
      emit: () => {
        throw new Error('EPIPE');
      },
    });

    bus.publish({ orgId: ORG, threadKey: 't-1', kind: 'message', message: {} as never });
    await flush();

    expect(registry.size).toBe(0);
  });
});
