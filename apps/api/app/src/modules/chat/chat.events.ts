/**
 * Domain events ChatService emits on the app-wide bus. Chat knows nothing
 * about who listens — the notifications listener subscribes, same shape as
 * the task events. Emitted inside the request scope, so handlers inherit the
 * tenant context.
 */
export const CHAT_EVENTS = {
  /** Someone replied in a session thread owned by somebody else. */
  SESSION_REPLY: 'chat.session-reply',
} as const;

export interface SessionReplyEvent {
  orgId: string;
  threadKey: string;
  sessionId: string;
  ownerId: string;
  fromId: string;
  preview: string;
}
