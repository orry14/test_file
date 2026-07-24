/**
 * Direct messages between two users — the "talk to your manager" widget's
 * store. One thread per user pair (regardless of entry point, per the comms
 * plan); voice/twin turns will join the same threads in the twin phase.
 */

export interface ChatMessage {
  id: string;
  /** Canonical pair key — `threadKeyFor(a, b)`. Also the storage pk, so a
   * whole conversation lives in one partition. */
  threadKey: string;
  fromId: string;
  toId: string;
  text: string;
  createdAt: string;
  /** Set when the recipient marked the thread read at/after this message. */
  readAt?: string | null;
  /** Set when this message was converted into a task (source `chat`). */
  taskId?: string | null;
}

/** Same key for either direction — sorted pair. */
export const threadKeyFor = (a: string, b: string): string => [a, b].sort().join('|');

/** A thread summary for the widget's conversation list. */
export interface ChatThreadSummary {
  threadKey: string;
  /** The OTHER participant. */
  peerId: string;
  lastMessage: ChatMessage;
  /** Messages from the peer the caller hasn't read yet. */
  unread: number;
}
