import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { AppConfigService } from '../config/config.service.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { BlobService } from '../storage/blob.service.js';
import { TasksService } from '../tasks/tasks.service.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import { OmniagentClient } from './omniagent.client.js';
import { TwinRepository } from './twin.repository.js';
import {
  LEADER_TWIN_ID,
  suggestionHash,
  twinThreadKey,
  type AgentOption,
  type Checkin,
  type CheckinDigest,
  type CheckinDigestEntry,
  type TaskSuggestion,
  type Twin,
  type TwinMessage,
  type TwinStatus,
} from './twin.types.js';

/**
 * The check-in "day" in the TEAM's timezone, not the server's. UTC would roll
 * the day over at 05:30 IST — an evening check-in and a (late) midnight one
 * would land on different dates. en-CA formats as yyyy-mm-dd.
 */
const TEAM_TZ = process.env.TEAM_TIMEZONE || 'Asia/Kolkata';
const today = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TEAM_TZ }).format(new Date());

/** Simple blocker heuristics until the twin brain drafts these itself. */
const BLOCKER_HINTS = [
  'blocked',
  'blocker',
  'stuck',
  'waiting on',
  'waiting for',
  'can’t',
  "can't",
];

/**
 * The digital twin (leader-first, per the locked V1): provisioning on the
 * Omniagent platform, member↔twin conversation threads, daily check-ins with
 * the dashboard read contract, call-connection minting, and task suggestions
 * with dismissal memory.
 *
 * Honesty rule: nothing here fakes AI. Without TWIN_PLATFORM_API_KEY the
 * conversation still PERSISTS (member turns, check-ins, suggestions), but any
 * path that needs the twin's brain or a call returns a clear 503.
 */
@Injectable()
export class TwinService {
  private readonly logger = new Logger(TwinService.name);

  constructor(
    private readonly repo: TwinRepository,
    private readonly omniagent: OmniagentClient,
    private readonly users: UsersService,
    private readonly teams: TeamsService,
    private readonly tasks: TasksService,
    private readonly cfg: AppConfigService,
    private readonly blob: BlobService,
  ) {}

  // ── twin lifecycle ──────────────────────────────────────────────────────

  async getTwin(): Promise<Twin | null> {
    return this.repo.getTwin(LEADER_TWIN_ID);
  }

  /**
   * Provision (or re-affirm) the leader twin on Omniagent.
   *
   * Staff-only, enforced by `@Roles('owner','admin')` on the route: the whole
   * endpoint is privileged, so the rule reads off the controller instead of
   * being buried here behind a `User.role` lookup that is no longer the
   * per-org answer.
   *
   * Adopt-only, and **self-healing across environments**: it always re-checks
   * the CURRENT platform's agent list, so a stored agent id from a different
   * host (dev vs prod) is detected and repaired instead of causing
   * AgentNotFound at call time. Creating an agent needs a CompanionId +
   * avatar/voice that only the Omniagent dashboard's photo pipeline provides,
   * so when the org has no agent we fail with a clear "set it up in the
   * dashboard" message rather than minting a faceless one.
   */
  async provision(actorId: string): Promise<Twin> {
    const existing = await this.repo.getTwin(LEADER_TWIN_ID);
    const now = new Date().toISOString();

    const fail = async (reason: string): Promise<never> => {
      await this.repo.upsertTwin({
        id: LEADER_TWIN_ID,
        ownerUserId: actorId,
        status: 'failed',
        createdAt: existing?.createdAt ?? now,
        failureReason: reason,
        ...(existing?.agentId ? { agentId: existing.agentId } : {}),
      });
      throw new ServiceUnavailableException(reason);
    };

    let agents;
    try {
      agents = await this.omniagent.listAgents();
    } catch (err) {
      return fail(err instanceof Error ? err.message : 'Could not reach the twin platform');
    }

    // Keep the stored agent only if it still exists on THIS platform; else
    // adopt whatever agent the org has set up in the dashboard.
    const stored = existing?.agentId && agents.find((a) => a.id === existing.agentId);
    const agent = stored || agents[0];
    if (!agent) {
      return fail(
        'No twin agent exists in this Omniagent organization yet. Create one in ' +
          'the Omniagent dashboard (a companion with an avatar from a photo, plus a ' +
          'voice), then click Connect again — it will adopt that agent.',
      );
    }

    const twin = await this.repo.upsertTwin({
      id: LEADER_TWIN_ID,
      ownerUserId: actorId,
      agentId: agent.id,
      status: 'ready',
      createdAt: existing?.createdAt ?? now,
      readyAt: now,
    });
    this.logger.log(`Leader twin ${stored ? 're-affirmed' : 'adopted'} agent ${agent.id}`);
    return twin;
  }

  /** Mint a voice/video connection for the caller (the widget's call button). */
  async createConnection(actorId: string): Promise<unknown> {
    const twin = await this.repo.getTwin(LEADER_TWIN_ID);
    if (twin?.status !== 'ready' || !twin.agentId) {
      throw new ServiceUnavailableException('The twin is not provisioned yet');
    }
    try {
      return await this.omniagent.createConnection(twin.agentId, actorId);
    } catch (err) {
      // A stored agent id that no longer exists on the platform (e.g. the
      // env/key was switched) → self-heal: flip the twin out of `ready` so
      // the UI re-shows "Connect twin", and an admin re-adopts in one click.
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('AgentNotFound') || msg.includes('(404)')) {
        await this.repo.upsertTwin({
          ...twin,
          status: 'failed',
          failureReason: 'The twin agent is no longer available on the platform — reconnect it.',
        });
      }
      throw err;
    }
  }

  // ── per-person twins ──────────────────────────────────────────────────────

  /** Only self or a platform admin may manage a given person's twin. */
  private async assertCanManageTwin(actorId: string, targetUserId: string): Promise<void> {
    if (actorId === targetUserId) return;
    const actor = await this.users.findByIdOrNull(actorId);
    if (actor?.role !== 'admin') {
      throw new ForbiddenException('Only an admin can manage someone else’s twin');
    }
  }

  /** Compact status shape the UI reads to gate call-vs-chat for a person. */
  private toStatus(userId: string, twin: Twin | null): TwinStatus {
    return {
      userId,
      configured: Boolean(twin?.agentId),
      hasAvatar: Boolean(twin?.previewUrl),
      ...(twin?.previewUrl ? { previewUrl: twin.previewUrl } : {}),
      ...(twin?.agentId ? { agentId: twin.agentId } : {}),
      ...(twin?.companionId ? { companionId: twin.companionId } : {}),
    };
  }

  /** A person's twin status (callable? avatar?). Anyone signed in may read it. */
  async statusFor(userId: string): Promise<TwinStatus> {
    return this.toStatus(userId, await this.repo.getTwin(userId));
  }

  /** Existing org agents offered in the picker (id, name, avatar preview). */
  async listAgentOptions(): Promise<AgentOption[]> {
    const agents = await this.omniagent.listAgents();
    return agents.map((a) => ({
      id: a.id,
      ...(a.name ? { name: a.name } : {}),
      ...(a.companionId ? { companionId: a.companionId } : {}),
      ...(a.previewUrl ? { previewUrl: a.previewUrl } : {}),
    }));
  }

  /**
   * Assign an existing Omniagent agent as `targetUserId`'s twin (self or
   * admin). We look the agent up so we can store its avatar preview — that's
   * what makes the twin video-callable vs chat-only. Agents made in the
   * dashboard from a photo carry a `previewUrl`; a bare/voice-only agent
   * doesn't, and the UI then shows chat-only.
   */
  async setTwinFromAgent(
    actorId: string,
    targetUserId: string,
    agentId: string,
  ): Promise<TwinStatus> {
    await this.assertCanManageTwin(actorId, targetUserId);
    const agents = await this.omniagent.listAgents();
    const agent = agents.find((a) => a.id === agentId);
    if (!agent) throw new NotFoundException('That agent no longer exists on the platform');

    // Resolve the avatar preview from the agent, or its companion.
    let previewUrl = agent.previewUrl;
    let videoLoopUrl: string | undefined;
    if (agent.companionId) {
      try {
        const companion = await this.omniagent.getCompanion(agent.companionId);
        previewUrl = previewUrl ?? companion.previewUrl ?? undefined;
        videoLoopUrl = companion.videoLoopUrl ?? undefined;
      } catch {
        /* companion lookup best-effort — the agent alone is enough to chat */
      }
    }

    const existing = await this.repo.getTwin(targetUserId);
    const now = new Date().toISOString();
    const twin = await this.repo.upsertTwin({
      id: targetUserId,
      ownerUserId: targetUserId,
      agentId: agent.id,
      ...(agent.companionId ? { companionId: agent.companionId } : {}),
      ...(previewUrl ? { previewUrl } : {}),
      ...(videoLoopUrl ? { videoLoopUrl } : {}),
      status: 'ready',
      createdAt: existing?.createdAt ?? now,
      readyAt: now,
    });
    this.logger.log(`Twin for ${targetUserId} set to agent ${agent.id} by ${actorId}`);
    return this.toStatus(targetUserId, twin);
  }

  /**
   * Create a brand-new twin FROM A PHOTO (+ optional voice), then assign it to
   * `targetUserId` (self or admin). Pipeline: upload media → Blob SAS URLs →
   * Omniagent `POST /public/digital-twins` (avatar generation) → create an
   * agent for the new companion → store the person's twin with its avatar.
   *
   * Consent/KYC is enforced by the platform; a `DigitalTwinConsentRequired`
   * error is surfaced verbatim so the UI can guide the person.
   */
  async createTwinFromPhoto(
    actorId: string,
    targetUserId: string,
    input: {
      firstName: string;
      lastName: string;
      description: string;
      gender: string;
      ethnicity: string;
      photo: { buffer: Buffer; contentType: string };
      voice?: { buffer: Buffer; contentType: string };
    },
  ): Promise<TwinStatus> {
    await this.assertCanManageTwin(actorId, targetUserId);
    if (!this.blob.isConfigured()) {
      throw new ServiceUnavailableException(
        'Media storage is not configured — set storage.containerName + BLOB_CONNECTION_STRING.',
      );
    }

    // 1. Host the photo (+ voice) so Omniagent can fetch them by URL.
    const pictureUrl = await this.blob.uploadBuffer(
      input.photo.buffer,
      input.photo.contentType,
      'twin-photos',
    );
    const voiceUrl = input.voice
      ? await this.blob.uploadBuffer(input.voice.buffer, input.voice.contentType, 'twin-voices')
      : undefined;

    // 2. Generate the twin companion (avatar) on Omniagent.
    const companion = await this.omniagent.createDigitalTwin({
      firstName: input.firstName,
      lastName: input.lastName,
      description: input.description,
      gender: input.gender,
      ethnicity: input.ethnicity,
      externalClientId: targetUserId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 32),
      pictureUrl,
      ...(voiceUrl ? { voiceUrl } : {}),
    });
    if (!companion?.id) {
      throw new ServiceUnavailableException('Twin generation returned no companion');
    }

    // 3. Bind an agent to the new companion so it's callable/chattable.
    const agent = await this.omniagent.createAgentForCompanion(
      companion.id,
      `${input.firstName} ${input.lastName}`.trim(),
    );

    // 4. Store the person's twin with its fresh avatar.
    const existing = await this.repo.getTwin(targetUserId);
    const now = new Date().toISOString();
    const twin = await this.repo.upsertTwin({
      id: targetUserId,
      ownerUserId: targetUserId,
      agentId: agent.id,
      companionId: companion.id,
      ...(companion.previewUrl ? { previewUrl: companion.previewUrl } : {}),
      ...(companion.videoLoopUrl ? { videoLoopUrl: companion.videoLoopUrl } : {}),
      status: 'ready',
      createdAt: existing?.createdAt ?? now,
      readyAt: now,
    });
    this.logger.log(`Twin created from photo for ${targetUserId} (companion ${companion.id})`);
    return this.toStatus(targetUserId, twin);
  }

  /** Clear a person's twin (self or admin). */
  async unsetTwin(actorId: string, targetUserId: string): Promise<TwinStatus> {
    await this.assertCanManageTwin(actorId, targetUserId);
    const existing = await this.repo.getTwin(targetUserId);
    if (existing) {
      await this.repo.upsertTwin({
        ...existing,
        agentId: undefined,
        companionId: undefined,
        previewUrl: undefined,
        videoLoopUrl: undefined,
        status: 'none',
      });
    }
    return this.toStatus(targetUserId, null);
  }

  /**
   * Mint a call connection to a specific person's twin. Requires that person
   * to have a configured twin WITH an avatar — otherwise it's chat-only and we
   * say so (the UI gates the button, this is the server-side guard).
   */
  async createConnectionTo(actorId: string, targetUserId: string): Promise<unknown> {
    const twin = await this.repo.getTwin(targetUserId);
    if (!twin?.agentId) {
      throw new ServiceUnavailableException('That person hasn’t set up a twin yet');
    }
    if (!twin.previewUrl) {
      throw new ServiceUnavailableException(
        'That twin has no avatar — video isn’t enabled. You can still chat.',
      );
    }
    return this.omniagent.createConnection(twin.agentId, actorId);
  }

  // ── conversation ────────────────────────────────────────────────────────

  async listMessages(actorId: string, after?: string): Promise<TwinMessage[]> {
    return this.repo.listMessages(twinThreadKey(LEADER_TWIN_ID, actorId), after);
  }

  /**
   * A member's turn. Always persisted; also drives the active check-in
   * (blocker detection). The twin's REPLY requires the platform — when it's
   * not configured we persist the turn and return `reply: null` so the UI can
   * say so honestly.
   */
  async sendMessage(
    actorId: string,
    text: string,
  ): Promise<{ message: TwinMessage; reply: TwinMessage | null }> {
    const trimmed = text.trim();
    if (!trimmed) throw new ConflictException('Message is empty');

    const checkin = await this.repo.getCheckin(`${actorId}:${today()}`);
    const inCheckin = checkin?.status === 'in_progress';

    const message = await this.repo.addMessage({
      id: uuidv4(),
      pkKey: twinThreadKey(LEADER_TWIN_ID, actorId),
      twinId: LEADER_TWIN_ID,
      memberId: actorId,
      role: 'user',
      text: trimmed.slice(0, 4000),
      via: 'chat',
      kind: inCheckin ? 'checkin' : 'free',
      createdAt: new Date().toISOString(),
    });

    // Blocker detection feeds the check-in + dashboard (heuristic until the
    // twin brain owns it — flagged, never silently guessed beyond keywords).
    if (inCheckin && checkin && BLOCKER_HINTS.some((h) => trimmed.toLowerCase().includes(h))) {
      await this.repo.upsertCheckin({
        ...checkin,
        blockers: [
          ...checkin.blockers,
          { text: trimmed.slice(0, 300), detectedAt: message.createdAt },
        ],
      });
    }

    // The twin's reply needs the platform brain; realtime turns arrive over
    // the Omniagent connection (voice/chat SDK) and are mirrored via
    // `mirrorTwinTurn`. No key → no reply, and we say so.
    return { message, reply: null };
  }

  /** Mirror a finalized twin/voice turn (from the platform session) into the thread. */
  async mirrorTwinTurn(
    actorId: string,
    input: { role: 'user' | 'twin'; text: string; via: 'chat' | 'voice' },
  ): Promise<TwinMessage> {
    return this.repo.addMessage({
      id: uuidv4(),
      pkKey: twinThreadKey(LEADER_TWIN_ID, actorId),
      twinId: LEADER_TWIN_ID,
      memberId: actorId,
      role: input.role,
      text: input.text.slice(0, 4000),
      via: input.via,
      kind: 'free',
      createdAt: new Date().toISOString(),
    });
  }

  // ── check-ins ───────────────────────────────────────────────────────────

  /**
   * Today's check-in for the caller, or null. The DAY is computed HERE (team
   * timezone) — clients must never derive it themselves, or a UTC/IST skew
   * shows yesterday's state around midnight.
   */
  async getTodayCheckin(actorId: string): Promise<Checkin | null> {
    return this.repo.getCheckin(`${actorId}:${today()}`);
  }

  /** Open (or resume) today's check-in. */
  async startCheckin(actorId: string): Promise<Checkin> {
    const id = `${actorId}:${today()}`;
    const existing = await this.repo.getCheckin(id);
    if (existing) return existing;
    return this.repo.upsertCheckin({
      id,
      memberId: actorId,
      date: today(),
      status: 'in_progress',
      blockers: [],
      startedAt: new Date().toISOString(),
    });
  }

  /**
   * Finish today's check-in. `summary` is the member's own wrap-up for now —
   * when the twin brain is live it drafts this and the member just confirms.
   * Also mines the summary for a task suggestion (dismissal-memory-deduped).
   */
  async completeCheckin(actorId: string, summary: string): Promise<Checkin> {
    const id = `${actorId}:${today()}`;
    const existing = (await this.repo.getCheckin(id)) ?? (await this.startCheckin(actorId));
    const done = await this.repo.upsertCheckin({
      ...existing,
      status: 'completed',
      summary: summary.trim().slice(0, 2000),
      completedVia: 'chat',
      completedAt: new Date().toISOString(),
    });
    return done;
  }

  /** Dashboard read contract: admins/managers see all; members their own. */
  async listCheckins(actorId: string, q: { memberId?: string; date?: string }): Promise<Checkin[]> {
    const actor = await this.users.findByIdOrNull(actorId);
    const staff = actor?.role === 'admin' || (await this.teams.isManagerAnywhere(actorId));
    const scope = staff ? q : { ...q, memberId: actorId };
    return this.repo.listCheckins(scope);
  }

  /**
   * The admin (Edo) check-in digest for a day — every roster member's status,
   * with blocked members surfaced as escalations. Admin-only, read-only
   * aggregation of existing check-in docs: no AI call, no productivity score.
   * "Summarize, don't measure" — the whole point of the Edo view.
   */
  async buildDigest(actorId: string, date?: string): Promise<CheckinDigest> {
    const actor = await this.users.findByIdOrNull(actorId);
    if (actor?.role !== 'admin') {
      throw new ForbiddenException('Only an admin can view the check-in digest');
    }
    const day = date?.trim() || today();

    const [checkins, roster] = await Promise.all([
      this.repo.listCheckins({ date: day }),
      this.users.listForAdmin(),
    ]);
    const byMember = new Map(checkins.map((c) => [c.memberId, c]));

    const entries: CheckinDigestEntry[] = roster.map((u) => {
      const c = byMember.get(u.id);
      const status: CheckinDigestEntry['status'] = !c
        ? 'not_checked_in'
        : c.blockers.length > 0
          ? 'blocked'
          : c.status === 'completed'
            ? 'done'
            : 'in_progress';
      return {
        memberId: u.id,
        name: u.name?.trim() || u.email,
        checkedIn: c?.status === 'completed',
        status,
        summary: c?.summary ?? null,
        blockers: c?.blockers ?? [],
      };
    });

    const escalations = entries.filter((e) => e.blockers.length > 0);
    return {
      date: day,
      stats: {
        total: entries.length,
        checkedIn: entries.filter((e) => e.checkedIn).length,
        blocked: escalations.length,
        notCheckedIn: entries.filter((e) => e.status === 'not_checked_in').length,
      },
      escalations,
      entries,
    };
  }

  // ── task suggestions (dismissal memory) ─────────────────────────────────

  /**
   * Raise a suggestion for a member — used by the twin's tool-calls and by
   * check-in mining. DROPPED silently when the same content was already
   * added or dismissed (the "never ask twice" rule).
   */
  async raiseSuggestion(
    memberId: string,
    title: string,
    notes?: string,
  ): Promise<TaskSuggestion | null> {
    const contentHash = suggestionHash(title, notes);
    const resolved = await this.repo.findResolvedByHash(memberId, contentHash);
    if (resolved) return null; // dismissal memory — never re-raise
    const pending = await this.repo.listSuggestions(memberId, 'pending');
    if (pending.some((s) => s.contentHash === contentHash)) return null; // already asked

    return this.repo.upsertSuggestion({
      id: uuidv4(),
      memberId,
      contentHash,
      title: title.slice(0, 160),
      ...(notes ? { notes: notes.slice(0, 2000) } : {}),
      state: 'pending',
      createdAt: new Date().toISOString(),
    });
  }

  async listSuggestions(actorId: string): Promise<TaskSuggestion[]> {
    return this.repo.listSuggestions(actorId, 'pending');
  }

  /** Accept → create the real task (source `checkin`) and remember the hash. */
  async acceptSuggestion(actorId: string, id: string): Promise<TaskSuggestion> {
    const s = await this.repo.getSuggestion(id);
    if (!s || s.memberId !== actorId) throw new NotFoundException('Suggestion not found');
    if (s.state !== 'pending') return s;
    const task = await this.tasks.createTask(actorId, {
      title: s.title,
      notes: s.notes ?? '',
      source: 'checkin',
    });
    return this.repo.upsertSuggestion({
      ...s,
      state: 'added',
      taskId: task.id,
      resolvedAt: new Date().toISOString(),
    });
  }

  /** Dismiss → hidden forever (the hash blocks any identical future suggestion). */
  async dismissSuggestion(actorId: string, id: string): Promise<TaskSuggestion> {
    const s = await this.repo.getSuggestion(id);
    if (!s || s.memberId !== actorId) throw new NotFoundException('Suggestion not found');
    if (s.state !== 'pending') return s;
    return this.repo.upsertSuggestion({
      ...s,
      state: 'dismissed',
      resolvedAt: new Date().toISOString(),
    });
  }
}
