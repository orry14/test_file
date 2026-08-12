import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  ROPETEAM_EVENTS,
  type SessionsDroppedEvent,
  type WorkArrivedEvent,
} from '../ropeteam/ropeteam.events.js';
import { ChatRepository } from './chat.repository.js';
import { projectChannelKey, sessionThreadKey } from './chat.types.js';
import { ChatStreamBus } from './chat-stream.bus.js';

/**
 * When sessions leave a member's snapshot — retraction, purge, the history
 * floor or the cap — the conversation ABOUT them goes too. Chat learns this
 * by event because the work layer may never import the chat domain (S13);
 * the emit happens inside the request scope, so the tenant context is here.
 */
@Injectable()
export class ChatSessionRetirementListener {
  private readonly logger = new Logger(ChatSessionRetirementListener.name);

  constructor(
    private readonly repo: ChatRepository,
    private readonly bus: ChatStreamBus,
  ) {}

  /**
   * New work landed for some projects — ping their rooms so an open Work tab
   * refreshes. Card summaries changed is ALL this says: which project. Never
   * who — the room door is not the member-visibility door, so a name on this
   * frame would leak hidden members. The registry runs the door per
   * subscriber, so nobody hears about a room they could not open.
   */
  @OnEvent(ROPETEAM_EVENTS.WORK_ARRIVED)
  onWorkArrived(evt: WorkArrivedEvent): void {
    for (const projectKey of evt.projectKeys) {
      this.bus.publish({
        orgId: evt.orgId,
        threadKey: projectChannelKey(evt.orgId, projectKey),
        kind: 'work',
        work: { projectKey },
      });
    }
  }

  @OnEvent(ROPETEAM_EVENTS.SESSIONS_DROPPED)
  async onSessionsDropped(evt: SessionsDroppedEvent): Promise<void> {
    for (const sessionId of evt.sessionIds) {
      const threadKey = sessionThreadKey(evt.memberId, sessionId);
      // Best-effort with retries: the event fires once, so a persistent
      // failure here is the one gap retraction has — logged loudly.
      for (let attempt = 1; ; attempt++) {
        try {
          await this.repo.deleteThreadCascade(threadKey);
          break;
        } catch (err) {
          if (attempt >= 3) {
            this.logger.error(
              `Retiring a dropped session's thread failed after ${attempt} tries: ${err instanceof Error ? err.message : String(err)}`,
            );
            break;
          }
          await new Promise((r) => setTimeout(r, 250 * attempt));
        }
      }
    }
  }
}
