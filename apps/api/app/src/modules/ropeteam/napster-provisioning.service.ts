import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { UsersService } from '../users/users.service.js';
import type { RopeSyncContext } from './device-signature.guard.js';
import { NapsterClient } from './napster-client.js';
import { NapsterKbSyncService } from './napster-kb-sync.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import type { RopeNapsterProfile } from './ropeteam.types.js';
import { ToolSessionStore } from './tool-session.store.js';

/**
 * The cross-session-memory key for one MEMBERSHIP — sha256(orgId:memberId),
 * truncated to the 32 chars the platform field allows. Deterministic, so the
 * bucket follows the person across devices; org-qualified, so the same person
 * in two orgs is two buckets. (Truncating a SHA-256 to 128 bits keeps
 * collisions out of practical reach.)
 */
export function membershipMemoryKey(orgId: string, memberId: string): string {
  return createHash('sha256').update(`${orgId}:${memberId}`).digest('hex').slice(0, 32);
}

/**
 * Lazily provisions each member's Napster resources — their own omniagent
 * (fronting the shared Edo companion) plus their own knowledge collection —
 * and mints per-call WebRTC connection tokens against that agent.
 *
 * The per-member agent+KB pair is the data-isolation boundary: on a member's
 * check-in call the avatar can only retrieve from THAT member's collection,
 * and `externalClientId` scopes cross-session memory to them as well. Tools
 * (functions) are shared across agents; they scope by memberId server-side.
 */
@Injectable()
export class NapsterProvisioningService {
  private readonly logger = new Logger(NapsterProvisioningService.name);
  /** Collapses concurrent first-call provisioning for the same member. */
  private readonly inflight = new Map<string, Promise<RopeNapsterProfile>>();

  constructor(
    private readonly repo: RopeteamRepository,
    private readonly users: UsersService,
    private readonly napster: NapsterClient,
    private readonly kbSync: NapsterKbSyncService,
    private readonly toolSessions: ToolSessionStore,
  ) {}

  /**
   * The member's agent+KB, creating both on first use — and MIGRATING the
   * agent whenever the env config has moved on (companion swapped, voice
   * changed, tools added): the env is the source of truth, so an admin
   * changes ROPETEAM_NAPSTER_* once and every member's agent follows on
   * their next call, no manual reprovision. Migration reuses the member's
   * existing knowledge base, so history/retrieval carry over; only the
   * disposable agent is recreated. Steady state stays a single point-read.
   */
  async ensureMemberAgent(memberId: string): Promise<RopeNapsterProfile> {
    const existing = await this.repo.findNapsterProfile(memberId);
    if (existing && !this.driftedFromEnv(existing)) return existing;

    const running = this.inflight.get(memberId);
    if (running) return running;

    const task = (
      existing
        ? this.migrate(existing).catch((err) => {
            // A failed migration (typo'd companion id, platform hiccup) must not
            // break check-ins — keep the old agent working and log loudly.
            this.logger.error(
              `Agent migration for ${memberId} failed — keeping old agent: ${String(err)}`,
            );
            return existing;
          })
        : this.provision(memberId)
    ).finally(() => this.inflight.delete(memberId));
    this.inflight.set(memberId, task);
    return task;
  }

  /** True when the stored agent no longer matches the env (companion/voice/tools). */
  private driftedFromEnv(profile: RopeNapsterProfile): boolean {
    const env = this.napster.env();
    if (!env.companionId) return false; // env unconfigured — keep what exists
    const fns = (ids: string[]) => [...ids].sort().join(',');
    return (
      profile.companionId !== env.companionId ||
      profile.voiceId !== env.voiceId ||
      fns(profile.functionIds ?? []) !== fns(env.functionIds)
    );
  }

  /** Recreate the agent under the current env config, keeping the member's KB. */
  private async migrate(profile: RopeNapsterProfile): Promise<RopeNapsterProfile> {
    const env = this.napster.env();
    const user = await this.users.findById(profile.memberId);
    const agentId = await this.napster.createAgent({
      name: `Edo · ${user.name ?? user.email}`,
      companionId: env.companionId,
      voiceId: env.voiceId,
      knowledgeBaseId: profile.knowledgeBaseId, // reuse — history carries over
      functionIds: env.functionIds,
    });
    const updated: RopeNapsterProfile = {
      ...profile,
      agentId,
      companionId: env.companionId,
      voiceId: env.voiceId,
      functionIds: env.functionIds,
      provider: env.provider,
      updatedAt: new Date().toISOString(),
    };
    await this.repo.saveNapsterProfile(updated);
    this.logger.warn(
      `Agent migrated for ${profile.memberId}: ${profile.agentId} → ${agentId} ` +
        `(env config changed; old agent orphaned on the platform)`,
    );
    return updated;
  }

  private async provision(memberId: string): Promise<RopeNapsterProfile> {
    const user = await this.users.findById(memberId); // 404s on unknown member
    const env = this.napster.env();
    const displayName = user.name ?? user.email;

    const knowledgeBaseId = await this.napster.createKnowledgeBase(`ropeteam-${memberId}`);
    const agentId = await this.napster.createAgent({
      name: `Edo · ${displayName}`,
      companionId: env.companionId,
      voiceId: env.voiceId,
      knowledgeBaseId,
      functionIds: env.functionIds,
    });

    const now = new Date().toISOString();
    const profile: RopeNapsterProfile = {
      id: memberId,
      memberId,
      agentId,
      knowledgeBaseId,
      companionId: env.companionId,
      voiceId: env.voiceId,
      functionIds: env.functionIds,
      provider: env.provider,
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.saveNapsterProfile(profile);
    this.logger.log(
      `Provisioned Napster agent for ${memberId} — agent ${agentId}, kb ${knowledgeBaseId}`,
    );
    // Seed the fresh collection (profile / activity / whatever history exists)
    // so even the very first call has grounding. Debounced + best-effort.
    this.kbSync.scheduleMemberSync(memberId);
    return profile;
  }

  /**
   * POST /call-session — ensure the calling device's member has an agent, then
   * mint a short-lived WebRTC token against it. The desktop passes the token
   * straight to the Web SDK; the Napster API key never leaves this server.
   */
  async createCallSession(
    ctx: RopeSyncContext,
    body: Record<string, unknown>,
  ): Promise<{ token: string; sessionId: string; agentId: string; memberId: string }> {
    const memberId = ctx.device.memberId;
    const profile = await this.ensureMemberAgent(memberId);
    const clientInstructions = typeof body.instructions === 'string' ? body.instructions : '';

    // The tool session is what lets the webhook trust a tool call: it records
    // — under the member's own device signature — who this call belongs to and
    // which tenant it runs in. The ref goes to the agent in its instructions;
    // the webhook resolves it back and refuses anything that disagrees.
    let email = '';
    try {
      email = (await this.users.findById(memberId)).email;
    } catch {
      /* member row raced away — the session still pins memberId/org */
    }
    const session = this.toolSessions.create({
      memberId,
      orgId: ctx.orgId,
      email,
      agentId: profile.agentId,
    });

    // Tool guidance is injected HERE, not by the client: the device signature
    // is the authority on who's calling, so the identifiers the agent passes to
    // tools come from the server, never from renderer-supplied text.
    const toolBlock =
      `\n\n# Tools\n` +
      `You have tools available on this call. Whenever a tool takes a sessionRef, pass exactly ` +
      `"${session.ref}"; whenever it takes a memberId, pass exactly "${memberId}". Never invent or alter either.\n` +
      `- Near the start of the call, call get_member_context to ground your questions in their real recent work.\n` +
      `- At the END of the check-in, call save_checkin with one short line per field ('none' where empty), then confirm out loud that it's saved.`;
    const conn = await this.napster.createAgentConnection(profile.agentId, {
      instructions: `${clientInstructions}${toolBlock}`.trim(),
      // Keyed by the MEMBERSHIP, not the person: one human in two orgs must be
      // two memory buckets on Napster's side, or a check-in in org A leaks
      // context into their calls in org B. Hashing (orgId, memberId) together
      // gives a stable per-membership key that still follows the person across
      // laptops within an org.
      externalClientId: membershipMemoryKey(ctx.orgId, memberId),
    });
    return { ...conn, agentId: profile.agentId, memberId };
  }

  /**
   * POST /admin/reprovision — forget a member's profile so their next call
   * provisions a fresh agent with the CURRENT env (tools, voice, companion).
   * The escape hatch for agents created before ROPETEAM_NAPSTER_FUNCTION_IDS
   * was set — an agent pins the function ids it was created with. The old
   * agent/KB are left orphaned on the platform (ids are logged for cleanup).
   */
  async reprovision(
    actorId: string,
    memberId: string,
  ): Promise<{ ok: true; forgotten: { agentId: string; knowledgeBaseId: string } | null }> {
    if (!callerIsOrgStaff()) {
      throw new ForbiddenException('Only an admin can re-provision a member agent');
    }
    await this.users.findById(memberId); // 404s if the member doesn't exist
    const existing = await this.repo.findNapsterProfile(memberId);
    if (existing) {
      await this.repo.deleteNapsterProfile(memberId);
      this.logger.warn(
        `Re-provision: forgot agent ${existing.agentId} / kb ${existing.knowledgeBaseId} ` +
          `for ${memberId} (orphaned on the platform) — requested by ${actorId}`,
      );
      return {
        ok: true,
        forgotten: { agentId: existing.agentId, knowledgeBaseId: existing.knowledgeBaseId },
      };
    }
    return { ok: true, forgotten: null };
  }
}
