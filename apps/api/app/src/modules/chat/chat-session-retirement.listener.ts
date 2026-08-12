import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ROPETEAM_EVENTS, type SessionsDroppedEvent } from '../ropeteam/ropeteam.events.js';
import { ChatRepository } from './chat.repository.js';
import { sessionThreadKey } from './chat.types.js';

/**
 * When sessions leave a member's snapshot — retraction, purge, the history
 * floor or the cap — the conversation ABOUT them goes too. Chat learns this
 * by event because the work layer may never import the chat domain (S13);
 * the emit happens inside the request scope, so the tenant context is here.
 */
@Injectable()
export class ChatSessionRetirementListener {
  private readonly logger = new Logger(ChatSessionRetirementListener.name);

  constructor(private readonly repo: ChatRepository) {}

  @OnEvent(ROPETEAM_EVENTS.SESSIONS_DROPPED)
  async onSessionsDropped(evt: SessionsDroppedEvent): Promise<void> {
    for (const sessionId of evt.sessionIds) {
      try {
        await this.repo.deleteThreadCascade(sessionThreadKey(evt.memberId, sessionId));
      } catch (err) {
        this.logger.warn(
          `Retiring the thread for a dropped session failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
}
