import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { displayNameFrom } from '../ropeteam/display-name.js';
import { ROPETEAM_EVENTS, type UnblockMatchedEvent } from '../ropeteam/ropeteam.events.js';
import { UsersService } from '../users/users.service.js';
import { ChatRepository } from './chat.repository.js';
import { ChatService } from './chat.service.js';

/**
 * The chat half of the stuck↔solved matcher. The work layer decides who is
 * blocked, whose shipped work may unblock them, and who opted out; this side
 * only speaks. It DMs the stuck member — never a channel, because a "you look
 * stuck, ask them" note is a private nudge, not a room announcement.
 *
 * Once per (window, blocked): the digest regenerates on nearly every read, so
 * the event re-fires constantly and the persisted claim is what keeps it to a
 * single DM — even if a later regeneration lands on a different solver. A failed
 * send clears its claim so the next digest retries.
 */
@Injectable()
export class UnblockAgentService {
  private readonly logger = new Logger(UnblockAgentService.name);

  constructor(
    private readonly chat: ChatService,
    private readonly repo: ChatRepository,
    private readonly users: UsersService,
  ) {}

  @OnEvent(ROPETEAM_EVENTS.UNBLOCK_MATCHED)
  onMatched(evt: UnblockMatchedEvent): void {
    void this.suggest(evt).catch(() => {});
  }

  async suggest(evt: UnblockMatchedEvent): Promise<number> {
    if (!evt.matches.length) return 0;
    const names = await this.users.findManyByIds(evt.matches.map((m) => m.solverId));
    let sent = 0;
    for (const m of evt.matches) {
      const key = `unblock:${evt.windowFrom}:${m.blockedId}`;
      if (await this.repo.wasAnnounced(evt.orgId, key)) continue;
      await this.repo.markAnnounced(evt.orgId, key);
      const u = names.get(m.solverId);
      const who = displayNameFrom(u?.name, u?.email) || 'a teammate';
      const where = m.project ? ` in ${m.project}` : '';
      const text = `**Someone may be able to unblock you** — ${who} shipped “${m.solverTitle.slice(0, 200)}”${where} this week. Looks related to what you’re stuck on — worth a quick sync.`;
      try {
        if (await this.chat.dmAsAgent(evt.orgId, m.blockedId, text)) sent += 1;
      } catch (e) {
        this.logger.warn(`Unblock DM failed: ${e instanceof Error ? e.message : 'unknown'}`);
        await this.repo.clearAnnounced(evt.orgId, key).catch(() => {});
      }
    }
    return sent;
  }
}
