import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { displayNameFrom } from '../ropeteam/display-name.js';
import {
  ROPETEAM_EVENTS,
  type AgentAnsweredEvent,
  type BlockerRaisedEvent,
  type CollisionDetectedEvent,
  type RecapReadyEvent,
} from '../ropeteam/ropeteam.events.js';
import { UsersService } from '../users/users.service.js';
import { ChatRepository } from './chat.repository.js';
import { ChatService } from './chat.service.js';
import { projectChannelKey } from './chat.types.js';

/**
 * The project-room agents' chat half: the work layer computes and emits, this
 * listener speaks. Quiet by the house style — agent posts never badge and
 * never chime — and idempotent the same way the digest announcer is: a
 * persisted row per announce key, written before the post, so a redeploy or a
 * second instance cannot say the same thing twice.
 *
 * A hidden member never surfaces here. The room door is not the member-
 * visibility door, and a stored post cannot be scoped per reader — so a pair
 * or a blocker naming someone with hideFromPeers is skipped outright; their
 * manager still sees the same collision in the digest, where reads scope.
 */
@Injectable()
export class WorkAgentListener {
  private readonly logger = new Logger(WorkAgentListener.name);

  constructor(
    private readonly chat: ChatService,
    private readonly repo: ChatRepository,
    private readonly users: UsersService,
  ) {}

  @OnEvent(ROPETEAM_EVENTS.COLLISION_DETECTED)
  onCollision(evt: CollisionDetectedEvent): void {
    void this.headsUp(evt).catch(() => {});
  }

  @OnEvent(ROPETEAM_EVENTS.BLOCKER_RAISED)
  onBlocker(evt: BlockerRaisedEvent): void {
    void this.relayBlocker(evt).catch(() => {});
  }

  @OnEvent(ROPETEAM_EVENTS.RECAP_READY)
  onRecap(evt: RecapReadyEvent): void {
    void this.postRecap(evt).catch(() => {});
  }

  @OnEvent(ROPETEAM_EVENTS.AGENT_ANSWERED)
  onAnswer(evt: AgentAnsweredEvent): void {
    void this.chat.postAsAgent(evt.orgId, evt.threadKey, evt.text).catch((e) => {
      this.logger.warn(`Agent answer post failed: ${e instanceof Error ? e.message : 'unknown'}`);
    });
  }

  /** Once per pair per project per week: worth a sync, said quietly. */
  async headsUp(evt: CollisionDetectedEvent): Promise<number> {
    const hidden = await this.users.listHiddenFromPeers();
    let posted = 0;
    for (const pair of evt.pairs.slice(0, 3)) {
      if (hidden.has(pair.a) || hidden.has(pair.b)) continue;
      const key = `collision:${evt.projectKey}:${pair.a}:${pair.b}:${evt.windowFrom}`;
      if (!(await this.claim(evt.orgId, key))) continue;
      const names = await this.namesOf([pair.a, pair.b]);
      const dirs = pair.sharedDirs.filter((d) => d !== '.').slice(0, 3);
      const where = dirs.length ? ` (${dirs.join(', ')})` : '';
      const text = `**Worth a sync** — ${names[pair.a]} and ${names[pair.b]} are editing the same files this week${where}.`;
      if (await this.post(evt.orgId, evt.projectKey, key, text)) posted += 1;
    }
    return posted;
  }

  /** A blocker in the member's own words, once, in the room they work in. */
  async relayBlocker(evt: BlockerRaisedEvent): Promise<boolean> {
    const hidden = await this.users.listHiddenFromPeers();
    if (hidden.has(evt.memberId)) return false;
    const key = `blocker:${evt.memberId}:${evt.ts}`;
    if (!(await this.claim(evt.orgId, key))) return false;
    const names = await this.namesOf([evt.memberId]);
    const text = `**Blocker** — ${names[evt.memberId]}: ${evt.text.slice(0, 300)}`;
    return this.post(evt.orgId, evt.projectKey, key, text);
  }

  /** One recap per project per local day — the text arrives composed. */
  async postRecap(evt: RecapReadyEvent): Promise<boolean> {
    const key = `recap:${evt.projectKey}:${evt.day}`;
    if (!(await this.claim(evt.orgId, key))) return false;
    return this.post(evt.orgId, evt.projectKey, key, evt.text);
  }

  /** Write-first idempotence — the digest announcer's exact shape. */
  private async claim(orgId: string, key: string): Promise<boolean> {
    if (await this.repo.wasAnnounced(orgId, key)) return false;
    await this.repo.markAnnounced(orgId, key);
    return true;
  }

  private async post(
    orgId: string,
    projectKey: string,
    key: string,
    text: string,
  ): Promise<boolean> {
    try {
      const posted = await this.chat.postAsAgent(orgId, projectChannelKey(orgId, projectKey), text);
      return Boolean(posted);
    } catch (e) {
      // A failed send retries on the next event; a thrown one must not leak
      // out of a listener that runs inside somebody's sync request.
      this.logger.warn(`Agent post failed: ${e instanceof Error ? e.message : 'unknown'}`);
      await this.repo.clearAnnounced(orgId, key).catch(() => {});
      return false;
    }
  }

  private async namesOf(ids: string[]): Promise<Record<string, string>> {
    const users = await this.users.findManyByIds(ids);
    const out: Record<string, string> = {};
    for (const id of ids) {
      const u = users.get(id);
      out[id] = displayNameFrom(u?.name, u?.email) || id;
    }
    return out;
  }
}
