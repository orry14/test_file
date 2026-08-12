import { io, type Socket } from 'socket.io-client';

export interface ChatHandlers {
  onReady?: () => void;
  onMessage?: (threadKey: string, message: any) => void;
  onAgentAsked?: (message: any) => void;
  onTyping?: (threadKey: string, userId: string) => void;
  onPresence?: (ids: string[]) => void;
  onReaction?: (threadKey: string, messageId: string, reactions: any[]) => void;
  onRead?: (threadKey: string) => void;
  /** Bell-style events addressed to THIS user (e.g. session_reply). */
  onNotification?: (n: any) => void;
  /** Card summaries changed for a project room — a pointer, never content. */
  onWork?: (threadKey: string, projectKey: string) => void;
}

/**
 * The desktop's chat socket.
 *
 * The app has no JWT — it proves identity by signing request bodies with its
 * device key, and a socket handshake has no body to sign. So it asks the main
 * process for a short-lived ticket (one signed POST) and hands that to the
 * handshake. The ticket lives ~60s: long enough to connect, useless if leaked,
 * and refetched on every reconnect.
 */
/**
 * ONE connection for the whole app, not one per screen.
 *
 * This used to be opened by the Chat component and torn down when it
 * unmounted, which made presence mean "is looking at Chat right now" rather
 * than "is around" — and nobody sits on Chat while they work in Workbench. So
 * the connection is a module singleton the app shell holds open for its whole
 * life, and every screen SUBSCRIBES to it instead of owning it.
 *
 * Subscribers are refcounted only so the socket can be closed on sign-out; the
 * shell's own subscription is what keeps it alive the rest of the time.
 */
let shared: ReturnType<typeof openChatSocket> | null = null;
const subscribers = new Set<ChatHandlers>();
/**
 * The last roster the server sent.
 *
 * Presence is pushed on connect and then only when somebody joins or leaves.
 * The shell opens the connection, so that first push lands BEFORE any screen
 * has subscribed — Chat mounts later and would wait for an unrelated person to
 * connect before it learned who was online. Replaying the last value to each
 * new subscriber costs nothing and makes late arrival the normal case it is.
 */
let lastPresence: string[] = [];

const fanOut = (name: keyof ChatHandlers, ...args: any[]) => {
  for (const h of [...subscribers]) {
    try {
      (h[name] as any)?.(...args);
    } catch {
      /* one bad subscriber must not stop the others */
    }
  }
};

/** Subscribe to the shared socket, opening it if this is the first caller. */
export function subscribeChat(handlers: ChatHandlers = {}) {
  subscribers.add(handlers);
  if (!shared) shared = openChatSocket(fanOutHandlers);
  else if (lastPresence.length) handlers.onPresence?.(lastPresence);
  return () => {
    subscribers.delete(handlers);
  };
}

/** Close the one connection — sign-out, not navigation. */
export function closeChatSocket() {
  subscribers.clear();
  lastPresence = [];
  shared?.close();
  shared = null;
}

export const chatTyping = (threadKey: string) => shared?.typing(threadKey);

const fanOutHandlers: ChatHandlers = {
  onReady: () => fanOut('onReady'),
  onMessage: (threadKey, message) => fanOut('onMessage', threadKey, message),
  onAgentAsked: (message) => fanOut('onAgentAsked', message),
  onTyping: (threadKey, userId) => fanOut('onTyping', threadKey, userId),
  onPresence: (ids) => {
    lastPresence = ids;
    fanOut('onPresence', ids);
  },
  onReaction: (threadKey, messageId, reactions) =>
    fanOut('onReaction', threadKey, messageId, reactions),
  onRead: (threadKey) => fanOut('onRead', threadKey),
  onNotification: (n) => fanOut('onNotification', n),
  onWork: (threadKey, projectKey) => fanOut('onWork', threadKey, projectKey),
};

export function openChatSocket(handlers: ChatHandlers = {}) {
  let socket: Socket | null = null;
  let closed = false;

  const connect = async () => {
    if (closed) return;
    const got = await window.tokenAPI?.chatStreamTicket?.().catch(() => null);
    if (!got || !got.ticket || closed) return;
    socket = io(`${got.origin}/chat`, {
      auth: { token: got.ticket },
      transports: ['websocket'],
    });
    socket.on('connect', () => handlers.onReady?.());
    socket.on('message', (d) => {
      if (!d?.threadKey) return;
      handlers.onMessage?.(d.threadKey, d.message);
      // The agent is summoned by a message, so the socket is where it starts.
      if (d.message) handlers.onAgentAsked?.(d.message);
    });
    socket.on('session-message', (d) => {
      if (d?.threadKey) handlers.onMessage?.(d.threadKey, d.message);
    });
    socket.on('work', (d) => {
      if (d?.threadKey) handlers.onWork?.(d.threadKey, d.projectKey ?? '');
    });
    socket.on('typing', (d) => d?.threadKey && d?.userId && handlers.onTyping?.(d.threadKey, d.userId));
    socket.on('presence', (d) => handlers.onPresence?.(d?.online ?? []));
    // Counts only — `mine` is per reader and the server cannot broadcast it,
    // so the client keeps its own flag and takes the tally from here.
    socket.on('reaction', (d) =>
      handlers.onReaction?.(d?.threadKey, d?.messageId, d?.reactions ?? []),
    );
    // My own read, from another client — the unread dot drops everywhere.
    socket.on('read', (d) => d?.threadKey && handlers.onRead?.(d.threadKey));
    // Addressed to this user only — the registry gates on user + org.
    socket.on('notification', (d) => d?.notification && handlers.onNotification?.(d.notification));
    // A ticket outlives the handshake but not the session, so a reconnect needs
    // a fresh one — tear down and start over rather than retry a dead ticket.
    socket.on('disconnect', (reason) => {
      if (closed || reason === 'io client disconnect') return;
      socket?.close();
      socket = null;
      setTimeout(connect, 2000);
    });
  };

  void connect();

  return {
    typing: (threadKey: string) => socket?.emit('typing', { threadKey }),
    close: () => {
      closed = true;
      socket?.close();
      socket = null;
    },
  };
}
