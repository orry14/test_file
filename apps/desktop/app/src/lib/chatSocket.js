import { io } from 'socket.io-client';

/**
 * The desktop's chat socket.
 *
 * The app has no JWT — it proves identity by signing request bodies with its
 * device key, and a socket handshake has no body to sign. So it asks the main
 * process for a short-lived ticket (one signed POST) and hands that to the
 * handshake. The ticket lives ~60s: long enough to connect, useless if leaked,
 * and refetched on every reconnect.
 */
export function openChatSocket(handlers = {}) {
  let socket = null;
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
      handlers.onMessage?.(d.threadKey);
      // The agent is summoned by a message, so the socket is where it starts.
      if (d.message) handlers.onAgentAsked?.(d.message);
    });
    socket.on('typing', (d) => d?.threadKey && d?.userId && handlers.onTyping?.(d.threadKey, d.userId));
    socket.on('presence', (d) => handlers.onPresence?.(d?.online ?? []));
    // Counts only — `mine` is per reader and the server cannot broadcast it,
    // so the client keeps its own flag and takes the tally from here.
    socket.on('reaction', (d) =>
      handlers.onReaction?.(d?.threadKey, d?.messageId, d?.reactions ?? []),
    );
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
    typing: (threadKey) => socket?.emit('typing', { threadKey }),
    close: () => {
      closed = true;
      socket?.close();
      socket = null;
    },
  };
}
