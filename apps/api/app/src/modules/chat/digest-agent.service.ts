import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { REPORT_EVENTS, type DigestSavedEvent } from '../ropeteam/report.events.js';
import { ChatRepository } from './chat.repository.js';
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

  constructor(
    private readonly chat: ChatService,
    private readonly repo: ChatRepository,
  ) {}

  /**
   * Announce a freshly generated digest, once.
   *
   * `headline` is the digest's own opening line — the caller passes it rather
   * than this service reaching for the artifact, so nothing here needs to know
   * the digest's shape or re-derive who may see it.
   *
   * THE GUARD IS PERSISTED, and it has to be. It was a Map in this process's
   * memory, which forgets on every restart — and a redeploy is a restart, so
   * the agent re-announced the same week each time the API shipped. Measured:
   * three posts of the same digest in one day, on a day with eight deploys.
   * A row per (org, window) also makes a second instance safe, which the Map
   * never was.
   */
  @OnEvent(REPORT_EVENTS.DIGEST_SAVED)
  onDigestSaved(evt: DigestSavedEvent): void {
    void this.announce(evt.orgId, evt.windowFrom, evt.headline).catch(() => {});
  }

  async announce(orgId: string, windowFrom: string, headline: string): Promise<boolean> {
    if (!orgId || !windowFrom || !headline?.trim()) return false;
    // The write comes FIRST, so two concurrent saves cannot both get through.
    // A failure below clears it again, so a genuine send failure still retries.
    if (await this.repo.wasAnnounced(orgId, windowFrom)) return false;
    await this.repo.markAnnounced(orgId, windowFrom);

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
      await this.repo.clearAnnounced(orgId, windowFrom).catch(() => {});
      return false;
    }
  }
}
