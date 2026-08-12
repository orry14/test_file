import { io, type Socket } from 'socket.io-client';
import { config } from '../config';
import type { ApiChatMessage, ApiNotification } from './api';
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
  /** The message rides along so the sidebar can patch itself without a fetch. */
  onMessage?: (threadKey: string, message?: ApiChatMessage) => void;
  onTyping?: (threadKey: string, userId: string) => void;
  /** Card summaries changed for a project room — a pointer, never content. */
  onWork?: (threadKey: string, projectKey: string) => void;
  onPresence?: (online: string[]) => void;
  /** Counts only — `mine` is per reader and the server cannot broadcast it. */
  onReaction?: (
    threadKey: string,
    messageId: string,
    reactions: { emoji: string; count: number }[],
  ) => void;
  /** Another of MY clients read this thread — drop its unread dot here too. */
  onRead?: (threadKey: string) => void;
  /** A notification for me was just created — the bell learns without a poll. */
  onNotification?: (notification: ApiNotification) => void;
}

export interface ChatSocket {
  /** Tell the server I am typing. A frame, not an HTTP request. */
  typing: (threadKey: string) => void;
  close: () => void;
}

/**
 * ONE connection for the whole app, not one per screen.
 *
 * Owned by the Chat page, presence meant "is looking at Chat right now" —
 * nobody sits on Chat while they work, so everyone read as offline. The shell
 * holds this open for the app's life and every screen SUBSCRIBES.
 *
 * `lastPresence` is replayed to each new subscriber because presence is pushed
 * on connect and then only on join/leave: the shell connects first, so that
 * first push lands before any screen has subscribed.
 */
let shared: ChatSocket | null = null;
const subscribers = new Set<ChatSocketHandlers>();
let lastPresence: string[] = [];

const fanOut = <K extends keyof ChatSocketHandlers>(
  name: K,
  ...args: Parameters<NonNullable<ChatSocketHandlers[K]>>
): void => {
  for (const h of [...subscribers]) {
    try {
      (h[name] as ((...a: unknown[]) => void) | undefined)?.(...args);
    } catch {
      /* one bad subscriber must not stop the others */
    }
  }
};

const fanOutHandlers: ChatSocketHandlers = {
  onReady: () => fanOut('onReady'),
  onMessage: (threadKey, message) => fanOut('onMessage', threadKey, message),
  onTyping: (threadKey, userId) => fanOut('onTyping', threadKey, userId),
  onPresence: (ids) => {
    lastPresence = ids;
    fanOut('onPresence', ids);
  },
  onReaction: (threadKey, messageId, reactions) =>
    fanOut('onReaction', threadKey, messageId, reactions),
  onRead: (threadKey) => fanOut('onRead', threadKey),
  onNotification: (notification) => fanOut('onNotification', notification),
  onWork: (threadKey, projectKey) => fanOut('onWork', threadKey, projectKey),
};

/** Subscribe to the shared socket, opening it if this is the first caller. */
export function subscribeChat(handlers: ChatSocketHandlers = {}): () => void {
  subscribers.add(handlers);
  if (!shared) shared = openChatSocket(fanOutHandlers);
  else if (lastPresence.length) handlers.onPresence?.(lastPresence);
  return () => {
    subscribers.delete(handlers);
  };
}

/** Close the one connection — sign-out, not navigation. */
export function closeChatSocket(): void {
  subscribers.clear();
  lastPresence = [];
  shared?.close();
  shared = null;
}

export const chatTyping = (threadKey: string): void => shared?.typing(threadKey);

export function openChatSocket(handlers: ChatSocketHandlers): ChatSocket {
  const token = loadStoredToken();
  const socket: Socket = io(`${config.apiBaseUrl}/chat`, {
    auth: { token },
    transports: ['websocket'],
    withCredentials: true,
  });

  socket.on('connect', () => handlers.onReady?.());
  socket.on('message', (d: { threadKey?: string; message?: ApiChatMessage }) => {
    if (d?.threadKey) handlers.onMessage?.(d.threadKey, d.message);
  });
  socket.on('read', (d: { threadKey?: string }) => {
    if (d?.threadKey) handlers.onRead?.(d.threadKey);
  });
  socket.on('work', (d: { threadKey?: string; projectKey?: string }) => {
    if (d?.threadKey) handlers.onWork?.(d.threadKey, d.projectKey ?? '');
  });
  socket.on('session-message', (d: { threadKey?: string; message?: ApiChatMessage }) => {
    if (d?.threadKey) handlers.onMessage?.(d.threadKey, d.message);
  });
  socket.on('notification', (d: { notification?: ApiNotification }) => {
    if (d?.notification) handlers.onNotification?.(d.notification);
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
