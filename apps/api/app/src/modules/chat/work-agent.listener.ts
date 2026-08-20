import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { displayNameFrom } from '../ropeteam/display-name.js';
import { isNativeProjectMember } from '../ropeteam/project-standing.js';
import {
  ROPETEAM_EVENTS,
  type AgentAnsweredEvent,
  type BlockerRaisedEvent,
  type CollisionDetectedEvent,
  type ProjectDocSavedEvent,
  type RecapReadyEvent,
} from '../ropeteam/ropeteam.events.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import { ChatRepository } from './chat.repository.js';
import { ChatService } from './chat.service.js';
import { projectChannelKey } from './chat.types.js';
import { PROJECT_ACTIVE_WINDOW_MS } from './thread-access.js';

/**
 * The project-room agents' chat half: the work layer computes and emits, this
 * listener speaks. Quiet by the house style — agent posts never badge and
 * never chime — and idempotent the same way the digest announcer is: a
 * persisted claim per announce key, written FIRST, so re-offered events and a
 * second instance are one point read, never a second post.
 *
 * A stored post cannot be scoped per reader, so a name goes in only when the
 * room's whole active roster could open that member's cards anyway: never a
 * hideFromPeers member, never someone outside a roster member's teammate
 * view. A suppressed post keeps its claim — the digest is where a manager
 * sees what a room could not be told.
 */
@Injectable()
export class WorkAgentListener {
  private readonly logger = new Logger(WorkAgentListener.name);

  constructor(
    private readonly chat: ChatService,
    private readonly repo: ChatRepository,
    private readonly users: UsersService,
    private readonly teams: TeamsService,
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

  @OnEvent(ROPETEAM_EVENTS.PROJECT_DOC_SAVED)
  onProjectDoc(evt: ProjectDocSavedEvent): void {
    void this.announceDoc(evt).catch(() => {});
  }

  @OnEvent(ROPETEAM_EVENTS.AGENT_ANSWERED)
  onAnswer(evt: AgentAnsweredEvent): void {
    void this.chat.postAsAgent(evt.orgId, evt.threadKey, evt.text).catch((e) => {
      this.logger.warn(`Agent answer post failed: ${e instanceof Error ? e.message : 'unknown'}`);
    });
  }

  /** Once per pair per project per week: worth a sync, said quietly in the room
   *  AND privately to the two it names, each debounced on its own. */
  async headsUp(evt: CollisionDetectedEvent): Promise<number> {
    let posted = 0;
    for (const pair of evt.pairs.slice(0, 3)) {
      const base = `${evt.projectKey}:${pair.a}:${pair.b}:${evt.windowFrom}`;
      const key = `collision:${base}`;
      if (!(await this.claim(evt.orgId, key))) continue;
      if (!(await this.mayName(evt.projectKey, [pair.a, pair.b]))) continue;
      const names = await this.namesOf([pair.a, pair.b]);
      const dirs = pair.sharedDirs.filter((d) => d !== '.').slice(0, 3);
      const where = dirs.length ? ` (${dirs.join(', ')})` : '';
      const text = `**Worth a sync** — ${names[pair.a]} and ${names[pair.b]} are editing the same files this week${where}.`;
      if (await this.post(evt.orgId, evt.projectKey, key, text)) posted += 1;
      // The same fact, privately, to the two it names. mayName already proved
      // the room can name both and both can open that room, so a DM carrying
      // what the room already holds reveals nothing new.
      posted += await this.dmPair(evt.orgId, base, pair, names, where);
    }
    return posted;
  }

  /** DM each side of a colliding pair about the other, debounced per recipient
   *  so a re-offered event never messages the same person twice. */
  private async dmPair(
    orgId: string,
    base: string,
    pair: { a: string; b: string },
    names: Record<string, string>,
    where: string,
  ): Promise<number> {
    let sent = 0;
    for (const [me, other] of [
      [pair.a, pair.b],
      [pair.b, pair.a],
    ] as const) {
      const key = `collision-dm:${base}:${me}`;
      if (!(await this.claim(orgId, key))) continue;
      const text = `**Worth a sync** — you and ${names[other]} are editing the same files this week${where}.`;
      try {
        if (await this.chat.dmAsAgent(orgId, me, text)) sent += 1;
      } catch (e) {
        this.logger.warn(`Agent DM failed: ${e instanceof Error ? e.message : 'unknown'}`);
        await this.repo.clearAnnounced(orgId, key).catch(() => {});
      }
    }
    return sent;
  }

  /**
   * A blocker in the member's own words, once, in the room they work in.
   * Keyed on day + text, matching the store's own check-in dedupe — the same
   * words re-timestamped by the tool/recap-fallback race must not post twice,
   * and the ingest re-offers recent blockers on every sync by design.
   */
  async relayBlocker(evt: BlockerRaisedEvent): Promise<boolean> {
    const digest = createHash('sha256').update(evt.text).digest('hex').slice(0, 16);
    const key = `blocker:${evt.memberId}:${evt.ts.slice(0, 10)}:${digest}`;
    if (!(await this.claim(evt.orgId, key))) return false;
    if (!(await this.mayName(evt.projectKey, [evt.memberId]))) return false;
    const names = await this.namesOf([evt.memberId]);
    const text = `**Blocker** — ${names[evt.memberId]}: ${evt.text.replace(/\s+/g, ' ').trim().slice(0, 300)}`;
    return this.post(evt.orgId, evt.projectKey, key, text);
  }

  /** One recap per project per local day — the text arrives composed, and
   *  the composer already applied the naming rules this file holds. */
  async postRecap(evt: RecapReadyEvent): Promise<boolean> {
    const key = `recap:${evt.projectKey}:${evt.day}`;
    if (!(await this.claim(evt.orgId, key))) return false;
    return this.post(evt.orgId, evt.projectKey, key, evt.text);
  }

  /** Once per revision: the doc changed, in the room of the project it
   *  describes. Names no one, so it needs no mayName pass. */
  async announceDoc(evt: ProjectDocSavedEvent): Promise<boolean> {
    const key = `projdoc:${evt.projectKey}:${evt.kind}:${evt.rev}`;
    if (!(await this.claim(evt.orgId, key))) return false;
    const label = evt.kind === 'prd' ? 'PRD' : 'Decision log';
    const note = evt.note ? ` — ${evt.note}` : '';
    const text = `**${label} updated** (rev ${evt.rev})${note}`;
    return this.post(evt.orgId, evt.projectKey, key, text);
  }

  /** Write-first idempotence — the digest announcer's exact shape. */
  private async claim(orgId: string, key: string): Promise<boolean> {
    if (await this.repo.wasAnnounced(orgId, key)) return false;
    await this.repo.markAnnounced(orgId, key);
    return true;
  }

  /**
   * May the room's whole active roster see every one of these members?
   *
   * The audience is who can actually OPEN the room, which is native members —
   * not everyone on the derived roster. A Collab collaborator lands on that
   * roster by syncing work, and is deliberately nobody's teammate, so counting
   * them made `visibleToAll` false for essentially every native member: one
   * collaborator silently suppressed this project's collision and blocker posts
   * for the whole team, for a rolling week, renewed by every contribution. They
   * cannot read the room, so they were never part of the question.
   */
  private async mayName(projectKey: string, ids: string[]): Promise<boolean> {
    const hidden = await this.users.listHiddenFromPeers();
    if (ids.some((id) => hidden.has(id))) return false;
    const doc = await this.repo.findChannelProject(projectKey);
    const now = Date.now();
    const active = (doc?.members ?? []).filter(
      (m) => now - Date.parse(m.lastActiveAt) <= PROJECT_ACTIVE_WINDOW_MS,
    );
    const audience: string[] = [];
    for (const m of active) {
      const grant = await this.repo.findProjectAccessStatus(doc?.key ?? projectKey, m.memberId);
      if (isNativeProjectMember(true, grant)) audience.push(m.memberId);
    }
    for (const id of ids) {
      if (!(await this.teams.visibleToAll(audience, id))) return false;
    }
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
      // A failed send releases the claim — the re-offered event retries it.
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
