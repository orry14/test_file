import { io, type Socket } from 'socket.io-client';
import { config } from '../config';
import { loadStoredToken } from './authStorage';

/**
 * The live chat socket.
 *
 * socket.io rather than a raw WebSocket for the things it does that we would
 * otherwise write ourselves: reconnect with backoff, heartbeats, and a
 * handshake that carries a credential. The credential goes in `auth`, not a
 * query parameter, so it never lands in a server access log.
 *
 * The socket says WHEN something happened; the REST read with its composite
 * cursor is still what fetches. That is why a dropped frame costs nothing and
 * there is no replay logic here.
 */

export interface ChatSocketHandlers {
  /** Fired on connect AND every reconnect — the caller should re-read. */
  onReady?: () => void;
  onMessage?: (threadKey: string) => void;
  onTyping?: (threadKey: string, userId: string) => void;
  onPresence?: (online: string[]) => void;
  /** Counts only — `mine` is per reader and the server cannot broadcast it. */
  onReaction?: (
    threadKey: string,
    messageId: string,
    reactions: { emoji: string; count: number }[],
  ) => void;
}

export interface ChatSocket {
  /** Tell the server I am typing. A frame, not an HTTP request. */
  typing: (threadKey: string) => void;
  close: () => void;
}

export function openChatSocket(handlers: ChatSocketHandlers): ChatSocket {
  const token = loadStoredToken();
  const socket: Socket = io(`${config.apiBaseUrl}/chat`, {
    auth: { token },
    transports: ['websocket'],
    withCredentials: true,
  });

  socket.on('connect', () => handlers.onReady?.());
  socket.on('message', (d: { threadKey?: string }) => {
    if (d?.threadKey) handlers.onMessage?.(d.threadKey);
  });
  socket.on('typing', (d: { threadKey?: string; userId?: string }) => {
    if (d?.threadKey && d.userId) handlers.onTyping?.(d.threadKey, d.userId);
  });
  socket.on('presence', (d: { online?: string[] }) => handlers.onPresence?.(d?.online ?? []));

  socket.on(
    'reaction',
    (d: {
      threadKey?: string;
      messageId?: string;
      reactions?: { emoji: string; count: number }[];
    }) => {
      if (d?.threadKey && d.messageId) {
        handlers.onReaction?.(d.threadKey, d.messageId, d.reactions ?? []);
      }
    },
  );

  return {
    typing: (threadKey: string) => socket.emit('typing', { threadKey }),
    close: () => socket.close(),
  };
}
