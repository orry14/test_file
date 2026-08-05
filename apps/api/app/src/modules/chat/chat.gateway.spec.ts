import { describe, expect, it, jest } from '@jest/globals';
import { JwtService } from '@nestjs/jwt';
import { InProcessChatStreamBus } from './chat-stream.bus.js';
import { ChatStreamRegistry } from './chat-stream.registry.js';
import { STREAM_TOKEN_TYPE } from './chat-stream.tokens.js';
import { ChatGateway } from './chat.gateway.js';
import type { ChatService } from './chat.service.js';
import type { ThreadAccess } from './thread-access.js';

const jwt = new JwtService({ secret: 'test-secret', signOptions: { expiresIn: '5m' } });

const build = (typingImpl?: () => Promise<void>) => {
  const bus = new InProcessChatStreamBus();
  const access = { assertCanAccess: async () => {} } as unknown as ThreadAccess;
  const registry = new ChatStreamRegistry(bus, access);
  registry.onModuleInit();
  const chat = {
    typingInOrg: jest.fn(typingImpl ?? (async () => {})),
  } as unknown as ChatService;
  return { bus, registry, chat, gateway: new ChatGateway(registry, chat, jwt) };
};

/** A socket that records whether it was disconnected. */
const fakeSocket = (token?: string) => {
  const s = {
    id: Math.random().toString(36).slice(2),
    handshake: { auth: token ? { token } : {}, headers: {} },
    data: {} as Record<string, unknown>,
    disconnected: false,
    emit: () => true,
    disconnect: () => {
      s.disconnected = true;
      return s;
    },
  };
  return s;
};

describe('ChatGateway — the handshake is the boundary', () => {
  it('accepts the web app and registers it as a subscriber', async () => {
    const { gateway, registry } = build();
    const token = await jwt.signAsync({ typ: 'org', sub: 'u-1', org: 'org-a', role: 'member' });
    const socket = fakeSocket(token);

    await gateway.handleConnection(socket as never);

    expect(socket.disconnected).toBe(false);
    expect(registry.onlineIn('org-a')).toEqual(['u-1']);
  });

  it('accepts the desktop with its short-lived ticket', async () => {
    // The desktop has no JWT — it signs envelopes with a device key, which a
    // socket handshake has no room for, so it trades one signed POST for this.
    const { gateway, registry } = build();
    const token = await jwt.signAsync({ typ: STREAM_TOKEN_TYPE, sub: 'm-1', org: 'org-a' });
    const socket = fakeSocket(token);

    await gateway.handleConnection(socket as never);

    expect(registry.onlineIn('org-a')).toEqual(['m-1']);
  });

  it.each([
    ['no credential at all', undefined],
    ['a token signed with the wrong secret', 'forged'],
  ])('refuses %s', async (_label, kind) => {
    const { gateway, registry } = build();
    const token =
      kind === 'forged'
        ? await new JwtService({ secret: 'other' }).signAsync({
            typ: 'org',
            sub: 'u-1',
            org: 'org-a',
          })
        : undefined;
    const socket = fakeSocket(token);

    await gateway.handleConnection(socket as never);

    expect(socket.disconnected).toBe(true);
    expect(registry.size).toBe(0);
  });

  it('refuses an identity token — it names no tenant to gate fan-out on', async () => {
    const { gateway, registry } = build();
    const token = await jwt.signAsync({ typ: 'idn', sub: 'u-1' });
    const socket = fakeSocket(token);

    await gateway.handleConnection(socket as never);

    expect(socket.disconnected).toBe(true);
    expect(registry.size).toBe(0);
  });

  it('drops the subscriber when the socket disconnects', async () => {
    const { gateway, registry } = build();
    const token = await jwt.signAsync({ typ: 'org', sub: 'u-1', org: 'org-a' });
    const socket = fakeSocket(token);
    await gateway.handleConnection(socket as never);
    expect(registry.size).toBe(1);

    gateway.handleDisconnect(socket as never);

    expect(registry.size).toBe(0);
    expect(registry.onlineIn('org-a')).toEqual([]);
  });

  it('routes typing through the service so the door still runs', async () => {
    const { gateway, chat } = build();
    const token = await jwt.signAsync({ typ: 'org', sub: 'u-1', org: 'org-a', role: 'member' });
    const socket = fakeSocket(token);
    await gateway.handleConnection(socket as never);

    await gateway.onTyping(socket as never, { threadKey: 'channel:org-a:org' });

    expect(chat.typingInOrg).toHaveBeenCalledWith('org-a', 'u-1', 'channel:org-a:org', 'member');
  });

  it('says nothing back when the door refuses a typing signal', async () => {
    // An error would confirm the thread exists — the exact oracle the door
    // is there to prevent.
    const { gateway } = build(async () => {
      throw new Error('forbidden');
    });
    const token = await jwt.signAsync({ typ: 'org', sub: 'u-1', org: 'org-a' });
    const socket = fakeSocket(token);
    await gateway.handleConnection(socket as never);

    await expect(
      gateway.onTyping(socket as never, { threadKey: 'channel:other:org' }),
    ).resolves.toBeUndefined();
  });

  it('ignores a typing frame with no thread', async () => {
    const { gateway, chat } = build();
    const token = await jwt.signAsync({ typ: 'org', sub: 'u-1', org: 'org-a' });
    const socket = fakeSocket(token);
    await gateway.handleConnection(socket as never);

    await gateway.onTyping(socket as never, {});

    expect(chat.typingInOrg).not.toHaveBeenCalled();
  });
});
