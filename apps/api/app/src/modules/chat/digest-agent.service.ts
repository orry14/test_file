import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { REPORT_EVENTS, type DigestSavedEvent } from '../ropeteam/report.events.js';
import { ChatService } from './chat.service.js';
import { managersChannelKey, ROPETEAM_AGENT } from './chat.types.js';

/**
 * The first agent in the room.
 *
 * Buzz's premise was a Slack-like space with agents in it. This is the half
 * that makes the space worth opening: the team digest already exists, and it
 * sits on a page somebody has to remember to visit. An agent that says "the
 * week's picture is ready, here is the headline" turns a report you pull into
 * one that arrives.
 *
 * WHAT IT DOES NOT DO, and cannot:
 *
 *  - It does not call a model. Every model call in this product runs on the
 *    machine of whoever benefits from it, because there is no shared key. An
 *    agent post carries text the server already computed — never a fresh
 *    generation, which would need a credential this process does not have.
 *  - It posts to the MANAGERS channel, never #general and never a DM. The
 *    digest is a manager artifact; announcing it to everyone would publish
 *    per-person summaries to the whole org.
 *  - It never names a person beside a number. The headline is the digest's own
 *    prose, and the rules that keep cost away from names apply to it already.
 *
 * Idempotent per (org, window): announcing the same digest twice is the same
 * failure as the weekly email sending twice, and the guard is deliberately the
 * same shape.
 */
@Injectable()
export class DigestAgentService {
  private readonly logger = new Logger(DigestAgentService.name);
  /** `${orgId}` → the window we last announced. Process-local; see the caveat. */
  private readonly announced = new Map<string, string>();

  constructor(private readonly chat: ChatService) {}

  /**
   * Announce a freshly generated digest, once.
   *
   * `headline` is the digest's own opening line — the caller passes it rather
   * than this service reaching for the artifact, so nothing here needs to know
   * the digest's shape or re-derive who may see it.
   *
   * NOTE ON THE GUARD: `announced` is in this process's memory, so a second API
   * instance would announce a second time. That is the same limitation the
   * weekly digest email has, and it resolves with the same move — a shared
   * store. Until then this is single-instance-correct and stated, not assumed.
   */
  @OnEvent(REPORT_EVENTS.DIGEST_SAVED)
  onDigestSaved(evt: DigestSavedEvent): void {
    void this.announce(evt.orgId, evt.windowFrom, evt.headline).catch(() => {});
  }

  async announce(orgId: string, windowFrom: string, headline: string): Promise<boolean> {
    if (!orgId || !windowFrom || !headline?.trim()) return false;
    if (this.announced.get(orgId) === windowFrom) return false;
    this.announced.set(orgId, windowFrom);

    const text = `**This week's picture is ready.**\n\n${headline.trim()}`;
    try {
      const posted = await this.chat.postAsAgent(
        orgId,
        managersChannelKey(orgId),
        text,
        ROPETEAM_AGENT,
      );
      if (posted)
        this.logger.log(`Digest announced to managers (org=${orgId} window=${windowFrom})`);
      return Boolean(posted);
    } catch (e) {
      // An agent that cannot speak must not break the digest that produced it.
      this.logger.warn(`Digest announcement failed: ${e instanceof Error ? e.message : 'unknown'}`);
      this.announced.delete(orgId);
      return false;
    }
  }
}
