import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import type { OrgRole } from '../orgs/orgs.types.js';
import { ChatStreamRegistry } from './chat-stream.registry.js';
import { STREAM_TOKEN_TYPE } from './chat-stream.tokens.js';
import { ChatService } from './chat.service.js';

interface HandshakePayload {
  typ?: string;
  sub?: string;
  org?: string;
  role?: OrgRole;
}

/**
 * The live chat socket.
 *
 * WHY A SOCKET AND NOT SSE: the transports cost about the same to hold open —
 * one TCP connection per client either way. What differs is the direction back.
 * With SSE every typing ping is a full HTTP POST carrying headers; at 50k users
 * with a tenth of them typing that is roughly 2,000 requests a second of pure
 * envelope. Here it is a frame on a connection that already exists. The same
 * argument covers read receipts and reactions when they arrive.
 *
 * WHAT DID NOT CHANGE: every access rule. `ChatStreamRegistry` holds the
 * subscriber set and the fan-out, and it takes an `emit` callback rather than a
 * socket, so the door is still re-checked on EVERY event, tenancy is still
 * gated twice, and typing is still refused to anyone the door would refuse.
 * Swapping the transport swapped this file and the client — nothing about who
 * may see what.
 *
 * AUTH happens once, on the handshake, and the credential travels in
 * `auth.token` (a socket.io handshake field) rather than a query parameter, so
 * it never reaches an access log. Both clients are covered: the web sends its
 * org JWT, the desktop sends the short-lived ticket it gets from the
 * device-signed `chat-stream-ticket` route, because it has no JWT of its own.
 *
 * SCALING SEAM: this holds connections for ONE process. A second instance needs
 * `@socket.io/redis-adapter` here and a Redis-backed ChatStreamBus — the two
 * halves of the same move, and nothing else in chat has to know.
 */
@WebSocketGateway({
  namespace: '/chat',
  // The browser connects cross-origin (app.ropeteam.ai → api.ropeteam.ai).
  cors: { origin: true, credentials: true },
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(ChatGateway.name);
  /** socket.id → the registry's own unsubscribe for that connection. */
  private readonly leaving = new Map<string, () => void>();

  constructor(
    private readonly registry: ChatStreamRegistry,
    private readonly chat: ChatService,
    private readonly jwt: JwtService,
  ) {}

  async handleConnection(socket: Socket): Promise<void> {
    const raw =
      (socket.handshake.auth?.token as string | undefined) ??
      (socket.handshake.headers.authorization?.replace(/^Bearer /, '') || '');
    if (!raw) return this.refuse(socket, 'no credential');

    let payload: HandshakePayload;
    try {
      payload = await this.jwt.verifyAsync<HandshakePayload>(raw);
    } catch (e) {
      return this.refuse(socket, `bad credential: ${e instanceof Error ? e.message : 'unknown'}`);
    }
    // Same rule as the HTTP guard: only these two types, and both must name a
    // tenant — fan-out gates on the org, so a connection without one would
    // match nothing or, worse, be treated as matching anything.
    if (payload.typ !== 'org' && payload.typ !== STREAM_TOKEN_TYPE) {
      return this.refuse(socket, `unsupported typ=${String(payload.typ)}`);
    }
    if (!payload.sub || !payload.org) return this.refuse(socket, 'incomplete credential');

    const userId = payload.sub;
    const orgId = payload.org;
    const role = payload.role;
    socket.data.userId = userId;
    socket.data.orgId = orgId;
    socket.data.role = role;

    this.leaving.set(
      socket.id,
      this.registry.add({
        userId,
        orgId,
        role,
        emit: (event, data) => socket.emit(event, data),
        close: () => socket.disconnect(true),
      }),
    );
  }

  handleDisconnect(socket: Socket): void {
    this.leaving.get(socket.id)?.();
    this.leaving.delete(socket.id);
  }

  /**
   * "I am typing." The whole reason this is a socket: it costs a frame here and
   * a full HTTP request over SSE. Still routed through ChatService so it passes
   * the same door — a typing signal reveals that a thread exists and someone is
   * active in it, which is exactly what the door protects.
   */
  @SubscribeMessage('typing')
  async onTyping(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: { threadKey?: string },
  ): Promise<void> {
    const { userId, orgId, role } = socket.data as {
      userId?: string;
      orgId?: string;
      role?: OrgRole;
    };
    const threadKey = body?.threadKey;
    if (!userId || !orgId || !threadKey) return;
    try {
      await this.chat.typingInOrg(orgId, userId, threadKey, role);
    } catch {
      /* the door refused — say nothing back, an error would confirm the thread */
    }
  }

  private refuse(socket: Socket, why: string): void {
    this.logger.debug(`Refusing chat socket: ${why}`);
    socket.disconnect(true);
  }
}
