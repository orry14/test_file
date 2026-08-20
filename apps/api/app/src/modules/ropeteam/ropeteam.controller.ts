import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { ChatService } from '../chat/chat.service.js';
import { DeviceSignatureGuard } from './device-signature.guard.js';
import { EnrollDto } from './dto/enroll.dto.js';
import { IssueEnrollTokenDto } from './dto/issue-enroll-token.dto.js';
import { ReprovisionDto } from './dto/reprovision.dto.js';
import { PurgeDataDto } from './dto/purge-data.dto.js';
import { RevokeDeviceDto } from './dto/revoke-device.dto.js';
import { RotateKeyDto } from './dto/rotate-key.dto.js';
import { StoryRequestDto } from './dto/story-request.dto.js';
import { AdjustItemDto, ReportRequestDto, TeamDigestRequestDto } from './dto/report-request.dto.js';
import { TranscriptRequestDto } from './dto/transcript-request.dto.js';
import { Throttle } from '@nestjs/throttler';
import {
  THROTTLE_ACCESS_LIMIT,
  THROTTLE_ACCESS_TTL_MS,
  THROTTLE_CONTEXT_LIMIT,
  THROTTLE_CONTEXT_TTL_MS,
} from '../../common/constants/throttler.constants.js';
import { ProjectWorkRequestDto } from './dto/project-work.dto.js';
import {
  InviteCollaboratorDto,
  RespondCollaboratorDto,
  RequestAccessDto,
  DecideAccessDto,
  SetFounderDto,
  SetDiscoverableDto,
  RevokeCollaboratorDto,
} from './dto/project-access.dto.js';
import {
  ProjectDocRefreshDto,
  ProjectDocReviewDto,
  ProjectDocsRequestDto,
} from './dto/project-doc.dto.js';
import { ProjectSyncDto } from './dto/project-sync.dto.js';
import { SyncEnvelopeDto } from './dto/sync-envelope.dto.js';
import { JwtService } from '@nestjs/jwt';
import { STREAM_TICKET_TTL_SECONDS, STREAM_TOKEN_TYPE } from '../chat/chat-stream.tokens.js';
import { RopeSync } from './rope-sync.decorator.js';
import type { RopeSyncContext } from './device-signature.guard.js';
import { NapsterKbSyncService } from './napster-kb-sync.service.js';
import { NapsterProvisioningService } from './napster-provisioning.service.js';
import { RopeteamService } from './ropeteam.service.js';
import { StoryService } from './story.service.js';
import { ReportService } from './report.service.js';
import { DocService } from './doc.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { PathKnowledgeService } from './path-knowledge.service.js';
import { WorkAttributionService } from './work-attribution.service.js';
import { ProjectAdminService } from './project-admin.service.js';
import { LiveOverlapService } from './live-overlap.service.js';
import { ProjectCommitsService } from './project-commits.service.js';
import { measuredRead } from './collab-metrics.js';
import { DocLlmClient } from './doc-llm.client.js';
import { DigestMailService } from './digest-mail.service.js';
import { KB_DOC_TYPES, type KbDocType } from './ropeteam.types.js';
import { ToolKeyGuard } from './tool-key.guard.js';

/**
 * Rope Team — ingestion from the Ropeteam desktop app (device-signed, see
 * DeviceSignatureGuard) plus the JWT-authenticated reads that back the
 * manager Overview page. See ropeteam.types.ts for the data contract.
 */
@ApiTags('ropeteam')
@Controller('ropeteam')
export class RopeteamController {
  constructor(
    private readonly ropeteam: RopeteamService,
    private readonly napsterProvisioning: NapsterProvisioningService,
    private readonly kbSync: NapsterKbSyncService,
    private readonly story: StoryService,
    private readonly report: ReportService,
    private readonly doc: DocService,
    private readonly projectAccess: ProjectAccessService,
    private readonly pathKnowledge: PathKnowledgeService,
    private readonly workAttribution: WorkAttributionService,
    private readonly projectAdmin: ProjectAdminService,
    private readonly liveOverlap: LiveOverlapService,
    private readonly projectCommits_: ProjectCommitsService,
    private readonly docLlm: DocLlmClient,
    private readonly digestMail: DigestMailService,
    private readonly chat: ChatService,
    private readonly jwt: JwtService,
  ) {}

  // ── enrollment ──────────────────────────────────────────────────────────

  @Post('enroll-tokens')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Mint a one-time enrollment token to paste into the desktop app. Self-service by ' +
      'default; an admin may pass `userId` to mint one for someone else.',
  })
  issueEnrollToken(@CurrentUser() user: AuthenticatedUser, @Body() dto: IssueEnrollTokenDto) {
    return this.ropeteam.issueEnrollToken(user.id, dto.userId);
  }

  @Post('enroll')
  @Public()
  @ApiOperation({
    summary:
      'Redeem a one-time enrollment token and bind a new device public key. No signature ' +
      'yet — the token itself is the bootstrap credential.',
  })
  enroll(@Body() dto: EnrollDto) {
    return this.ropeteam.enroll(dto);
  }

  @Post('keys/rotate')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: "Rotate a device's key — signed by the CURRENT key." })
  rotateKey(@RopeSync() ctx: RopeSyncContext, @Body() dto: RotateKeyDto) {
    return this.ropeteam.rotateKey(ctx, dto.body.newPublicKey);
  }

  @Post('admin/revoke')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke a device immediately (admin only) — e.g. a lost laptop.' })
  revoke(@CurrentUser() user: AuthenticatedUser, @Body() dto: RevokeDeviceDto) {
    return this.ropeteam.revokeDevice(user.id, dto.memberId, dto.deviceId);
  }

  @Post('admin/purge')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      "Delete a member's synced activity by project and/or date (admin only). A project purge " +
      'also keeps that project out of future syncs, since sessions merge by id on every sync.',
  })
  purge(@CurrentUser() user: AuthenticatedUser, @Body() dto: PurgeDataDto) {
    return this.ropeteam.purgeMemberData(user.id, dto);
  }

  @Post('admin/reprovision')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      "Forget a member's Napster agent profile so their next call provisions a fresh agent " +
      'with the current tools/config (admin only).',
  })
  reprovision(@CurrentUser() user: AuthenticatedUser, @Body() dto: ReprovisionDto) {
    return this.napsterProvisioning.reprovision(user.id, dto.memberId);
  }

  @Get('devices')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Every enrolled device, every member (admin only) — backs the enrollment admin page.',
  })
  listDevices(@CurrentUser() user: AuthenticatedUser) {
    return this.ropeteam.listAllDevices(user.id);
  }

  // ── ingestion ───────────────────────────────────────────────────────────

  @Post('sync')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Accept a signed sync envelope: session_summaries | checkins | signals | ' +
      'heartbeat | profile (avatar) | session_transcripts (org-enabled, secrets ' +
      'redacted at source, stored encrypted).',
  })
  sync(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.acceptSync(ctx, dto);
  }

  // ── reads ───────────────────────────────────────────────────────────────

  @Get('snapshot')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'The team snapshot the manager Overview page polls. Admin/team-manager only.',
  })
  snapshot(@CurrentUser() user: AuthenticatedUser) {
    return this.ropeteam.getTeamSnapshot(user.id);
  }

  @Get('members/:userId')
  @ApiBearerAuth()
  @ApiOperation({ summary: "One member's snapshot — admin/manager, or the member themself." })
  member(@CurrentUser() user: AuthenticatedUser, @Param('userId') userId: string) {
    return this.ropeteam.getMemberSnapshot(user.id, userId);
  }

  @Get('digest/me')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Exactly the Tier-2 digest text the twin sees about you (auditability).',
  })
  myDigest(@CurrentUser() user: AuthenticatedUser) {
    return this.ropeteam.getMyDigest(user.id);
  }

  @Get('my/project-sync')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      "The caller's own project→org routing for the org they are signed into, " +
      'plus the projects the server has seen so the web can list them.',
  })
  myProjectSync(@CurrentUser() user: AuthenticatedUser) {
    return this.ropeteam.getMyProjectSync(user.id);
  }

  @Patch('my/project-sync')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Set one row of the caller's own project→org routing for this org.",
  })
  setMyProjectSync(@CurrentUser() user: AuthenticatedUser, @Body() dto: ProjectSyncDto) {
    return this.ropeteam.setMyProjectSync(user.id, dto.project, dto.rule);
  }

  @Post('story')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Generate (or return the cached) Individual Progress Story for a member over a time ' +
      'window — a manager-facing narrative. Admin/manager, or the member themself. The AI key ' +
      'stays server-side; only the narrative is returned. Pass `refresh` to regenerate.',
  })
  generateStory(@CurrentUser() user: AuthenticatedUser, @Body() dto: StoryRequestDto) {
    return this.story.generate(
      user.id,
      dto.memberId,
      { from: dto.from, to: dto.to, label: dto.window },
      { refresh: dto.refresh },
    );
  }

  // ── device-authenticated reads ─────────────────────────────────────────
  // The Electron app has no JWT/login of its own — only its device signature
  // — so these reuse the same signed envelope + DeviceSignatureGuard as
  // ingestion, with payloadType 'query', instead of a second auth mechanism.

  @Post('me/role')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary: "The calling device's manager status (role === 'admin'). Gates the app's Team tab.",
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- validated for its closed shape, not read
  myRole(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.getMyRole(ctx);
  }

  @Post('me/project-sync')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary: "Set one row of the calling device's own project→org routing for its org.",
  })
  setMyProjectSyncForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.setMyProjectSyncForDevice(ctx, dto.body);
  }

  @Post('team-snapshot')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary: "Full team snapshot for a device whose account is an admin — the app's Team tab.",
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- validated for its closed shape, not read
  teamSnapshotForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.getTeamSnapshotForDevice(ctx);
  }

  @Post('member-snapshot')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'One member’s full snapshot for a device — the drill-down behind a Team analytics card. ' +
      'Same admin/manager/self scope as the web’s GET members/:userId, and unlike the team ' +
      'read it keeps each session’s build screenshot so the report and story can show them. ' +
      'Target member rides in the signed envelope body.',
  })
  memberSnapshotForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const memberId =
      typeof b.memberId === 'string' && b.memberId ? b.memberId : ctx.device.memberId;
    return this.ropeteam.getMemberSnapshot(ctx.device.memberId, memberId);
  }

  @Post('project-work')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Every visible member's sessions for one project — a project room's Work tab.",
    description:
      'Tier-1 card fields only: titles, summaries, times, committed. No cost or token ' +
      'figures (cards carry names), no shots, no file sets. Teammate-scoped like every ' +
      'other member read; org staff see the whole roster.',
  })
  projectWork(@CurrentUser() user: AuthenticatedUser, @Body() dto: ProjectWorkRequestDto) {
    return this.ropeteam.getProjectWork(user.id, dto.projectKey);
  }

  @Post('project-work-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-work — same door, same fields.' })
  projectWorkForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const projectKey = typeof b.projectKey === 'string' ? b.projectKey : '';
    return this.ropeteam.getProjectWork(ctx.device.memberId, projectKey, ctx.role);
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Post('project-docs')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "A project's living documents — the PRD and the decision log.",
    description:
      'Same read door as project-work: org staff, the project roster, or a teammate of ' +
      'someone on it. Reads never generate; a missing doc means no device has written one yet.',
  })
  projectDocs(@CurrentUser() user: AuthenticatedUser, @Body() dto: ProjectDocsRequestDto) {
    return this.doc.getDocs(user.id, dto.projectKey);
  }

  @Post('project-doc-refresh')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Ask for a doc regeneration. Fire-and-forget onto the server key when one is configured; ' +
      'otherwise `kicked: false` — the doc updates from a project member’s own device.',
  })
  async projectDocRefresh(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ProjectDocRefreshDto,
  ) {
    // The read door first, so an outsider cannot spend the org's key or probe
    // which project keys exist.
    await this.doc.getDocs(user.id, dto.projectKey);
    if (!this.docLlm.isConfigured()) return { kicked: false };
    void this.doc.refreshDocInBackground(dto.projectKey, dto.kind);
    return { kicked: true };
  }

  // ── project collaboration access ────────────────────────────────────────
  // A grant is scoped to ONE project and opens ONE thing: that project's docs.
  // It never widens team visibility (listTeammateIds is untouched), and no
  // other reader consults it, so transcripts, screenshots, patches and DMs stay
  // exactly as unreachable as before.

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access/invite')
  @ApiOperation({
    summary:
      'Invite a member to collaborate on a project. Project members and org staff only. ' +
      'The invitee gets a pending invitation and reads nothing until they accept.',
  })
  inviteCollaborator(@CurrentUser() user: AuthenticatedUser, @Body() dto: InviteCollaboratorDto) {
    return this.projectAccess.invite(
      user.id,
      dto.projectKey,
      dto.memberId,
      { note: dto.note },
      user.role,
    );
  }

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access/respond')
  @ApiOperation({
    summary:
      'Accept or decline a project invitation addressed to you. Self-only — the acting ' +
      'member comes from the token, never the body.',
  })
  respondCollaborator(@CurrentUser() user: AuthenticatedUser, @Body() dto: RespondCollaboratorDto) {
    return this.projectAccess.respond(user.id, dto.projectKey, dto.accept);
  }

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access/request')
  @ApiOperation({
    summary:
      'Ask a discoverable project for access. Writes a `requested` grant that opens nothing ' +
      'until an approver acts. Undiscoverable projects answer as if they do not exist.',
  })
  requestCollaborator(@CurrentUser() user: AuthenticatedUser, @Body() dto: RequestAccessDto) {
    return this.projectAccess.request(user.id, dto.projectKey, { note: dto.note });
  }

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access/decide')
  @ApiOperation({
    summary:
      'Approve or decline someone’s access request. Project members and org staff only; ' +
      'nobody may decide their own request.',
  })
  decideCollaborator(@CurrentUser() user: AuthenticatedUser, @Body() dto: DecideAccessDto) {
    return this.projectAccess.decide(
      user.id,
      dto.projectKey,
      dto.memberId,
      dto.approve === true,
      user.role,
    );
  }

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access-decide-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-access/decide.' })
  decideCollaboratorForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    // The DECIDER is the device's member, from the verified envelope. Only the
    // subject of the decision comes from the body.
    return this.projectAccess.decide(
      ctx.device.memberId,
      typeof b.projectKey === 'string' ? b.projectKey : '',
      typeof b.memberId === 'string' ? b.memberId : '',
      b.approve === true,
      ctx.role,
    );
  }

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access-request-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-access/request.' })
  requestCollaboratorForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.projectAccess.request(
      ctx.device.memberId,
      typeof b.projectKey === 'string' ? b.projectKey : '',
      { note: typeof b.note === 'string' ? b.note : undefined },
    );
  }

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access/revoke')
  @ApiOperation({
    summary:
      'Revoke a collaborator’s access. Project members and org staff may revoke anyone’s; ' +
      'a collaborator may always revoke their own. Effective on the next read.',
  })
  revokeCollaborator(@CurrentUser() user: AuthenticatedUser, @Body() dto: RevokeCollaboratorDto) {
    return this.projectAccess.revoke(user.id, dto.projectKey, dto.memberId, user.role);
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Get('project-access')
  @ApiOperation({
    summary:
      'Collaborators on a project, plus your own pending/active invitations. The project ' +
      'list is gated on the same door that governs its docs.',
  })
  async listCollaborators(
    @CurrentUser() user: AuthenticatedUser,
    @Query('projectKey') projectKey?: string,
  ) {
    const mine = await this.projectAccess.listMine(user.id);
    if (!projectKey) return { collaborators: [], mine };
    // The read door IS the doc door — asking who else can see a project is only
    // answerable to someone who can see it. canRead is resolved by DocService
    // so the two can never drift.
    const canRead = await this.doc.canRead(user.id, projectKey, user.role);
    const panel = await this.projectAccess.listCollaborators(user.id, projectKey, canRead);
    return { ...panel, mine };
  }


  // ── owner/admin: project founder & discoverability ─────────────────────────
  // Both settings gate authorization (native access; requestability), so both
  // are org-staff-only — enforced by @Roles here AND by callerIsOrgStaff in the
  // service. Cross-org is free: the org-scoped repository cannot resolve
  // another org's project.
  @Get('project-admin')
  @Roles('owner', 'admin')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Inspect a project\u2019s founder, discoverability and eligible members. Owner/admin only.',
  })
  projectAdminInspect(
    @CurrentUser() user: AuthenticatedUser,
    @Query('projectKey') projectKey: string,
  ) {
    return this.projectAdmin.inspect(projectKey ?? '', user.role);
  }

  @Post('project-admin/founder')
  @Roles('owner', 'admin')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Designate a project\u2019s founder (the native-access member). Owner/admin only; the ' +
      'founder must be a roster member; audited; never taken from session metadata.',
  })
  projectAdminSetFounder(@CurrentUser() user: AuthenticatedUser, @Body() dto: SetFounderDto) {
    return this.projectAdmin.setFounder(
      user.id,
      dto.projectKey,
      dto.memberId,
      { expectedCurrentFounder: dto.expectedCurrentFounder },
      user.role,
    );
  }

  @Post('project-admin/discoverable')
  @Roles('owner', 'admin')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Enable or disable a project\u2019s discoverability. Owner/admin only.' })
  projectAdminSetDiscoverable(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SetDiscoverableDto,
  ) {
    return this.projectAdmin.setDiscoverable(user.id, dto.projectKey, dto.discoverable, user.role);
  }

  // ── discovery ────────────────────────────────────────────────────────────
  // Two tiers, never merged: what you may READ, and what you may merely ASK
  // about. `mine` is computed through the same `canRead` door as every other
  // read, so a revoke drops a project off this list on the next call too.
  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Get('projects-visible')
  @ApiOperation({
    summary:
      'Projects this member may read, plus discoverable ones they may request. Names and ' +
      'head-counts only — no docs, decisions, sessions or member identities.',
  })
  listVisibleProjects(@CurrentUser() user: AuthenticatedUser) {
    return this.doc.listProjectsFor(user.id, user.role);
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Post('projects-visible-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET projects-visible.' })
  listVisibleProjectsForDevice(@RopeSync() ctx: RopeSyncContext) {
    // The acting member is the DEVICE's, from the verified envelope — there is
    // deliberately no memberId in the body to read.
    return this.doc.listProjectsFor(ctx.device.memberId, ctx.role);
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Post('project-access-list-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET project-access.' })
  async listCollaboratorsForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const projectKey = typeof b.projectKey === 'string' ? b.projectKey : '';
    const mine = await this.projectAccess.listMine(ctx.device.memberId);
    if (!projectKey) return { collaborators: [], mine, canManage: false };
    const canRead = await this.doc.canRead(ctx.device.memberId, projectKey, ctx.role);
    const panel = await this.projectAccess.listCollaborators(
      ctx.device.memberId,
      projectKey,
      canRead,
    );
    // Whether THIS device's member may administer access — founder or org staff,
    // computed by the same authz the writes assert. The desktop renders Invite /
    // approve / revoke only when true; a client that shows them regardless is
    // still refused by invite()/decide()/revoke(). Convenience, not the boundary.
    const canManage = await this.projectAccess.canAdminister(
      ctx.device.memberId,
      projectKey,
      ctx.role,
    );
    return { ...panel, mine, canManage };
  }

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access-invite-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-access/invite.' })
  inviteCollaboratorForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    // The INVITER is the device's member, from the verified envelope; only the
    // invitee and note come from the body. invite() enforces founder-or-staff.
    return this.projectAccess.invite(
      ctx.device.memberId,
      typeof b.projectKey === 'string' ? b.projectKey : '',
      typeof b.memberId === 'string' ? b.memberId : '',
      { note: typeof b.note === 'string' ? b.note : undefined },
      ctx.role,
    );
  }

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access-revoke-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-access/revoke.' })
  revokeCollaboratorForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    // Same rule as the JWT door: a member may always revoke their OWN grant;
    // revoking anyone else's is founder-or-staff, enforced inside revoke().
    return this.projectAccess.revoke(
      ctx.device.memberId,
      typeof b.projectKey === 'string' ? b.projectKey : '',
      typeof b.memberId === 'string' ? b.memberId : '',
      ctx.role,
    );
  }

  // ── owner/admin: project founder & discoverability (device twins) ───────────
  // The device siblings of the three JWT project-admin routes above. There is no
  // @Roles guard here (device routes are @Public + DeviceSignatureGuard), so the
  // staff-only rule rests entirely on ProjectAdminService.assertStaff(ctx.role) —
  // the SAME check the JWT service call makes. No second authorization path.
  @Post('project-admin-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET project-admin. Owner/admin devices only.' })
  projectAdminInspectForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.projectAdmin.inspect(typeof b.projectKey === 'string' ? b.projectKey : '', ctx.role);
  }

  @Post('project-admin-founder-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-admin/founder. Owner/admin devices only.' })
  projectAdminSetFounderForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.projectAdmin.setFounder(
      ctx.device.memberId,
      typeof b.projectKey === 'string' ? b.projectKey : '',
      typeof b.memberId === 'string' ? b.memberId : '',
      {
        // Present-but-undefined and absent are different to setFounder (the
        // confirmation token vs. force). Only forward the field when the client
        // actually sent one, string or explicit null.
        ...(b.expectedCurrentFounder === undefined
          ? {}
          : {
              expectedCurrentFounder:
                typeof b.expectedCurrentFounder === 'string' ? b.expectedCurrentFounder : null,
            }),
      },
      ctx.role,
    );
  }

  @Post('project-admin-discoverable-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-admin/discoverable. Owner/admin devices only.' })
  projectAdminSetDiscoverableForDevice(
    @RopeSync() ctx: RopeSyncContext,
    @Body() dto: SyncEnvelopeDto,
  ) {
    const b = dto.body ?? {};
    return this.projectAdmin.setDiscoverable(
      ctx.device.memberId,
      typeof b.projectKey === 'string' ? b.projectKey : '',
      b.discoverable === true,
      ctx.role,
    );
  }

  @Throttle({ default: { limit: THROTTLE_ACCESS_LIMIT, ttl: THROTTLE_ACCESS_TTL_MS } })
  @Post('project-access-respond-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-access/respond.' })
  respondCollaboratorForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.projectAccess.respond(
      ctx.device.memberId,
      typeof b.projectKey === 'string' ? b.projectKey : '',
      b.accept === true,
    );
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Get('project-commits')
  @ApiOperation({
    summary:
      'Recent commits landed on a project — sha, branch, remote, who and when. METADATA ONLY: ' +
      'Ropeteam never stores or proxies the commit contents, and a reader inspects the change ' +
      'in their own clone.',
  })
  projectCommits(@CurrentUser() user: AuthenticatedUser, @Query('projectKey') projectKey: string) {
    return measuredRead(
      { route: 'project-commits', actorId: user.id, projectKey: projectKey ?? '' },
      () => this.projectCommits_.recentCommits(user.id, projectKey ?? '', user.role),
    );
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Post('project-commits-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET project-commits — same door, same fields.' })
  projectCommitsForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const key = typeof b.projectKey === 'string' ? b.projectKey : '';
    return measuredRead(
      { route: 'project-commits-device', actorId: ctx.device.memberId, projectKey: key },
      () => this.projectCommits_.recentCommits(ctx.device.memberId, key, ctx.role),
    );
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Get('project-changes')
  @ApiOperation({
    summary:
      'The change picture: recent commits (metadata only) plus per-member in-flight work as ' +
      'COUNTS — how many files, how big, how recent. No paths, no diffs, no content: the ' +
      'in-flight half needs org.workDetail, and commit contents live only in readers’ clones.',
  })
  projectChanges(@CurrentUser() user: AuthenticatedUser, @Query('projectKey') projectKey: string) {
    return measuredRead(
      { route: 'project-changes', actorId: user.id, projectKey: projectKey ?? '' },
      () => this.projectCommits_.recentChanges(user.id, projectKey ?? '', user.role),
    );
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Post('project-changes-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET project-changes — same door, same fields.' })
  projectChangesForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const key = typeof b.projectKey === 'string' ? b.projectKey : '';
    return measuredRead(
      { route: 'project-changes-device', actorId: ctx.device.memberId, projectKey: key },
      () => this.projectCommits_.recentChanges(ctx.device.memberId, key, ctx.role),
    );
  }


  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Get('work-attribution')
  @ApiOperation({
    summary:
      'Who worked on a feature, or what one member worked on — graded evidence, never a guess. ' +
      'CONFIRMED needs a commit or a validated decision citation; text matches alone are ' +
      'INFERRED; no match is answered as no recorded evidence.',
  })
  workAttributionRead(
    @CurrentUser() user: AuthenticatedUser,
    @Query('projectKey') projectKey: string,
    @Query('feature') feature?: string,
    @Query('member') member?: string,
  ) {
    return measuredRead(
      { route: 'work-attribution', actorId: user.id, projectKey: projectKey ?? '' },
      () => this.workAttribution.attribute(user.id, projectKey ?? '', { feature, member }, user.role),
    );
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Post('work-attribution-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET work-attribution — same door, same grading.' })
  workAttributionForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return measuredRead(
      {
        route: 'work-attribution-device',
        actorId: ctx.device.memberId,
        projectKey: typeof b.projectKey === 'string' ? b.projectKey : '',
      },
      () =>
        this.workAttribution.attribute(
          ctx.device.memberId,
          typeof b.projectKey === 'string' ? b.projectKey : '',
          {
            feature: typeof b.feature === 'string' ? b.feature : undefined,
            member: typeof b.member === 'string' ? b.member : undefined,
          },
          ctx.role,
        ),
    );
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Get('overlaps')
  @ApiOperation({
    summary:
      'Who else is editing the files you are editing on a project, right now. Self-only: the ' +
      'caller is always one side, and only the INTERSECTION with their own edits is returned. ' +
      'Requires org.workDetail.',
  })
  myOverlaps(
    @CurrentUser() user: AuthenticatedUser,
    @Query('projectKey') projectKey: string,
    @Query('windowHours') windowHours?: string,
  ) {
    return measuredRead({ route: 'overlaps', actorId: user.id, projectKey: projectKey ?? '' }, () =>
      this.liveOverlap.myOverlaps(
        user.id,
        projectKey ?? '',
        windowHours ? Number(windowHours) : undefined,
        user.role,
      ),
    );
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Post('overlaps-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET overlaps — same door, same fields.' })
  myOverlapsForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const key = typeof b.projectKey === 'string' ? b.projectKey : '';
    return measuredRead(
      { route: 'overlaps-device', actorId: ctx.device.memberId, projectKey: key },
      () =>
        this.liveOverlap.myOverlaps(
          ctx.device.memberId,
          key,
          typeof b.windowHours === 'number' ? b.windowHours : undefined,
          ctx.role,
        ),
    );
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Get('who-knows')
  @ApiOperation({
    summary:
      'Who has edited a path on a project — contributors, session counts and recency. ' +
      'Requires org.workDetail (Tier 1½). Never returns anyone’s file list.',
  })
  whoKnows(
    @CurrentUser() user: AuthenticatedUser,
    @Query('projectKey') projectKey: string,
    @Query('path') path: string,
  ) {
    return measuredRead(
      { route: 'who-knows', actorId: user.id, projectKey: projectKey ?? '' },
      () => this.pathKnowledge.whoKnows(user.id, projectKey ?? '', path ?? '', user.role),
    );
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Post('who-knows-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET who-knows — same door, same fields.' })
  whoKnowsForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const key = typeof b.projectKey === 'string' ? b.projectKey : '';
    return measuredRead(
      { route: 'who-knows-device', actorId: ctx.device.memberId, projectKey: key },
      () =>
        this.pathKnowledge.whoKnows(
          ctx.device.memberId,
          key,
          typeof b.path === 'string' ? b.path : '',
          ctx.role,
        ),
    );
  }

  @Post('project-doc-review')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Mark a doc revision reviewed (or back to draft). Project members and org staff.',
  })
  projectDocReview(@CurrentUser() user: AuthenticatedUser, @Body() dto: ProjectDocReviewDto) {
    return this.doc.setReviewed(user.id, dto.projectKey, dto.kind, dto.reviewed !== false);
  }

  @Post('mention-context-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Pre-compressed card lines for the local @ropeteam fallback — door-checked as ' +
      'the device member, Tier-1 fields only, never a conversation turn.',
  })
  mentionContextForDevice(@RopeSync() ctx: RopeSyncContext) {
    return this.ropeteam.buildMentionContext(ctx.device.memberId, ctx.role);
  }

  @Post('transcript-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "One session's stored conversation for a device — same door, decryption and " +
      'access logging as the JWT read. Target member and session ride in the signed body.',
  })
  transcriptForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const memberId =
      typeof b.memberId === 'string' && b.memberId ? b.memberId : ctx.device.memberId;
    const sessionId = typeof b.sessionId === 'string' ? b.sessionId : '';
    return this.ropeteam.getSessionTranscript(ctx.device.memberId, memberId, sessionId);
  }

  @Post('transcript-views-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Who viewed MY conversations — device twin, self only.' })
  transcriptViewsForDevice(@RopeSync() ctx: RopeSyncContext) {
    return this.ropeteam.getTranscriptViews(ctx.device.memberId);
  }

  @Post('members-list')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Org roster with roles for the desktop's People view — manager/admin devices only, read-only.",
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- validated for its closed shape, not read
  membersList(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.getMembersListForDevice(ctx);
  }

  @Post('members-assignable-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Assignable org roster (active + invited) for the desktop's collaborator invite picker — " +
      'the device twin of GET /users (listAssignable). Any enrolled member, same as the web.',
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- validated for its closed shape, not read
  membersAssignable(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.getAssignableMembersForDevice(ctx);
  }

  @Post('my-teams')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Teams visible to the calling device's member (admins: all; others: their own) — backs " +
      "the desktop Team tab's team switcher.",
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- validated for its closed shape, not read
  myTeams(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.getTeamsForDevice(ctx);
  }

  @Post('my-orgs')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Every org the calling device's member can enter — backs the desktop top bar's org " +
      'switcher, the device-door sibling of GET /me/orgs.',
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- validated for its closed shape, not read
  myOrgs(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.getMyOrgsForDevice(ctx);
  }

  @Post('switch-org')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Re-bind the calling device to another org the member belongs to — the desktop holds no ' +
      'JWT for /auth/switch-org, so the device signature is the credential.',
  })
  switchOrg(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.switchOrgForDevice(ctx, dto.body.orgId, dto.seq);
  }

  @Post('admin-op')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Manager/admin writes from the desktop (roles, remove, team CRUD) — the web's own " +
      'service methods, authorized by the enrolled role.',
  })
  adminOp(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.adminOpForDevice(ctx, dto.body);
  }

  @Post('set-manager')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Set (or clear, with managerId: null) a member's manager from the desktop app's " +
      "Overview tab — admin-only, same validation as the web's PATCH /users/:id/manager.",
  })
  setManager(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.setManagerForDevice(ctx, dto.body);
  }

  @Post('companion-config')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Shared Napster companion config (API key, companion id, voice) for the desktop check-in ' +
      'call — served centrally so members never paste their own keys.',
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- validated for its closed shape, not read
  companionConfig(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.getCompanionConfig(ctx);
  }

  @Post('my-checkins')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "The calling device's own recent check-ins — how the desktop confirms the save_checkin " +
      'tool landed after a call before falling back to recap parsing.',
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- validated for its closed shape, not read
  myCheckins(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.ropeteam.getMyCheckins(ctx);
  }

  @Post('story-for-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Individual Progress Story for the desktop Team tab — the same generation as POST /story, ' +
      'reached via the calling device signature. Target member + window params ride in the ' +
      "signed envelope's body (memberId, from, to, window, refresh).",
  })
  storyForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const memberId =
      typeof b.memberId === 'string' && b.memberId ? b.memberId : ctx.device.memberId;
    return this.story.generate(
      ctx.device.memberId,
      memberId,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
      { refresh: b.refresh === true },
    );
  }

  @Post('story-cached')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Return the CACHED progress story for a member+window WITHOUT generating one — the ' +
      'manager read path. No shared key involved; the story is whatever that member’s own ' +
      'device last generated + pushed (null if none yet). Same admin/manager/self scope as the ' +
      'member drill-down. Target member + window ride in the signed envelope body.',
  })
  storyCachedForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const memberId =
      typeof b.memberId === 'string' && b.memberId ? b.memberId : ctx.device.memberId;
    return this.story.getCached(
      ctx.device.memberId,
      memberId,
      typeof b.from === 'string' ? b.from : undefined,
    );
  }

  @Post('report')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      "Read a member's structured work report for a window — project-grouped items, each with a " +
      'complexity/impact/execution rubric and the sessions it came from. Admin/manager, or the ' +
      "member themself. Never generates: reports are produced on the member's own machine.",
  })
  memberReport(@CurrentUser() user: AuthenticatedUser, @Body() dto: ReportRequestDto) {
    return this.report.getReport(user.id, dto.memberId, dto.from, {
      from: dto.from,
      to: dto.to,
      label: dto.window,
      date: dto.date,
    });
  }

  @Post('transcript')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Read one session's conversation (Tier 2)",
    description:
      'Decrypts and returns the stored turns for a session the caller may already see. ' +
      'Org transcript sync must be on; private, forgotten and below-floor sessions have no ' +
      "conversation to read. Every read of someone else's conversation is logged and " +
      'visible to that member.',
  })
  transcript(@CurrentUser() user: AuthenticatedUser, @Body() dto: TranscriptRequestDto) {
    return this.ropeteam.getSessionTranscript(user.id, dto.memberId, dto.sessionId);
  }

  @Post('transcript-views')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Who viewed MY conversations',
    description: 'The member-visible half of transcript access logging. Self only.',
  })
  transcriptViews(@CurrentUser() user: AuthenticatedUser) {
    return this.ropeteam.getTranscriptViews(user.id);
  }

  @Post('team-digest')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      "Read the team digest for a window — every member's items re-scored on one scale, plus what " +
      'needs the manager. Admin or team manager only. Returns the cached digest immediately and ' +
      'kicks a server-side refresh when it is stale and a key is configured; a manager device ' +
      'refreshes it otherwise.',
  })
  teamDigest(@CurrentUser() user: AuthenticatedUser, @Body() dto: TeamDigestRequestDto) {
    return this.report.getDigest(
      user.id,
      { from: dto.from, to: dto.to, label: dto.window },
      user.role,
    );
  }

  @Post('adjust-item')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      "Override a work item's impact score, acknowledge it as a win, or mark a need handled. " +
      'Admin or team manager. Overrides win on read and are fed back into later digest prompts, ' +
      "so the rubric calibrates to this org's idea of what matters.",
  })
  adjustItem(@CurrentUser() user: AuthenticatedUser, @Body() dto: AdjustItemDto) {
    return this.report.adjustItem(user.id, dto, user.role);
  }

  @Post('digest-email/send-now')
  @Roles('owner', 'admin')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Send the weekly digest email immediately, bypassing the Monday-8am schedule. Admin only — ' +
      'for verifying delivery without waiting a week. The scheduled send stays off until ' +
      'ROPETEAM_WEEKLY_DIGEST=true.',
  })
  sendDigestEmailNow() {
    return this.digestMail.tick(true);
  }

  @Post('one-pager')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'The team digest as forwardable markdown — the update a manager sends upward, already ' +
      'written. Deterministic: no model call, no new spend.',
  })
  onePager(@CurrentUser() user: AuthenticatedUser, @Body() dto: TeamDigestRequestDto) {
    return this.report.getOnePager(
      user.id,
      { from: dto.from, to: dto.to, label: dto.window },
      user.role,
    );
  }

  @Post('one-on-one')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'A 1:1 prep card for one member — their wins, their blockers in their own words, and open ' +
      'questions worth asking. Admin/manager, or the member themself. Never a performance readout.',
  })
  oneOnOne(@CurrentUser() user: AuthenticatedUser, @Body() dto: ReportRequestDto) {
    return this.report.getPrep(user.id, dto.memberId, {
      from: dto.from,
      to: dto.to,
      label: dto.window,
    });
  }

  // ── device-signed READS of the report layer ───────────────────────────────
  // The desktop already WRITES all three artifacts (report-push / digest-push /
  // prep-push) but had no way to read them back, because every read was a
  // JWT-only web route. That asymmetry made desktop parity impossible: insights
  // and deltas are computed server-side at read time, so a device cannot derive
  // them from what it pushed. These five mirror the web reads exactly, with the
  // device signature standing in for the bearer token and the SAME scope checks
  // inside the service.

  // ── chat over the device door ────────────────────────────────────────────
  // The desktop holds no JWT, so the web's /api/chat/* routes are unreachable
  // from it. These are the device twins. Every one resolves the actor from the
  // SIGNED envelope (`ctx.device.memberId`) and then goes through the same
  // ThreadAccess door as the web — a device may not name a different actor.

  @Post('chat-inbox')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET /chat/inbox — my threads, newest first.' })
  chatInboxForDevice(@RopeSync() ctx: RopeSyncContext) {
    return this.chat.inbox(ctx.device.memberId);
  }

  @Post('chat-directory')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET /chat/directory.' })
  chatDirectoryForDevice(@RopeSync() ctx: RopeSyncContext) {
    return this.chat.directory(ctx.device.memberId);
  }

  @Post('chat-agent-reply')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Post an agent answer the member's own machine produced. The device did the " +
      "model call on that member's subscription; the server only checks the door.",
  })
  chatAgentReplyForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const body = (dto.body ?? {}) as { threadKey?: string; text?: string };
    return this.chat.replyAsAgentFor(
      ctx.device.memberId,
      String(body.threadKey ?? ''),
      String(body.text ?? ''),
      ctx.role,
    );
  }

  @Post('chat-stream-ticket')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Exchange one signed POST for a short-lived ticket that opens the chat stream. ' +
      'A device signs request BODIES, which a long-lived GET has none of.',
  })
  async chatStreamTicket(
    @RopeSync() ctx: RopeSyncContext,
  ): Promise<{ ticket: string; expiresIn: number }> {
    // Identity comes from the SERVER-SIDE device record, never the payload —
    // same rule as every other device route.
    const ticket = await this.jwt.signAsync(
      {
        typ: STREAM_TOKEN_TYPE,
        sub: ctx.device.memberId,
        org: ctx.orgId,
        role: ctx.role,
      },
      { expiresIn: STREAM_TICKET_TTL_SECONDS },
    );
    return { ticket, expiresIn: STREAM_TICKET_TTL_SECONDS };
  }

  @Post('chat-thread')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET /chat/thread/:key — pass threadKey and after.' })
  chatThreadForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const threadKey = typeof b.threadKey === 'string' ? b.threadKey : '';
    const after = typeof b.after === 'string' ? b.after : undefined;
    return this.chat.readThread(ctx.device.memberId, threadKey, after);
  }

  @Post('chat-members')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET /chat/thread/:key/members — a channel’s members.' })
  chatMembersForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const threadKey = typeof b.threadKey === 'string' ? b.threadKey : '';
    return this.chat.members(ctx.device.memberId, threadKey, ctx.role);
  }

  @Post('chat-post')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of POST /chat/thread/:key — post to a thread.' })
  chatPostForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const threadKey = typeof b.threadKey === 'string' ? b.threadKey : '';
    const text = typeof b.text === 'string' ? b.text : '';
    // The desktop sends this when the thread pane is open. Dropping it stored
    // the reply as an ordinary message, so it appeared BOTH in the pane and
    // inline in the conversation — the duplicate had no parent to hide under.
    const replyTo = typeof b.replyTo === 'string' && b.replyTo ? b.replyTo : undefined;
    return this.chat.postToThread(ctx.device.memberId, threadKey, text, { replyTo });
  }

  @Post('chat-replies')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of GET /chat/thread/:key/replies/:parentId.' })
  chatRepliesForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const threadKey = typeof b.threadKey === 'string' ? b.threadKey : '';
    const parentId = typeof b.parentId === 'string' ? b.parentId : '';
    return this.chat.readReplies(ctx.device.memberId, threadKey, parentId);
  }

  @Post('chat-react')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of POST /chat/.../react — toggle one emoji.' })
  chatReactForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const threadKey = typeof b.threadKey === 'string' ? b.threadKey : '';
    const messageId = typeof b.messageId === 'string' ? b.messageId : '';
    const emoji = typeof b.emoji === 'string' ? b.emoji : '';
    return this.chat.react(ctx.device.memberId, threadKey, messageId, emoji);
  }

  @Post('chat-edit')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of PATCH /chat/thread/:key/messages/:id.' })
  chatEditForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const threadKey = typeof b.threadKey === 'string' ? b.threadKey : '';
    const messageId = typeof b.messageId === 'string' ? b.messageId : '';
    const text = typeof b.text === 'string' ? b.text : '';
    return this.chat.editMessage(ctx.device.memberId, threadKey, messageId, text);
  }

  @Post('chat-delete')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of DELETE /chat/thread/:key/messages/:id.' })
  chatDeleteForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const threadKey = typeof b.threadKey === 'string' ? b.threadKey : '';
    const messageId = typeof b.messageId === 'string' ? b.messageId : '';
    return this.chat.deleteMessage(ctx.device.memberId, threadKey, messageId);
  }

  @Post('chat-read')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of POST /chat/thread/:key/read — move my cursor.' })
  chatReadForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const threadKey = typeof b.threadKey === 'string' ? b.threadKey : '';
    return this.chat.markThreadRead(ctx.device.memberId, threadKey);
  }

  @Post('report-cached')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Read a member's structured work report — the device twin of POST /report. Admin/manager, " +
      'or the calling member themself; the service enforces it. Target + window ride in the body.',
  })
  reportCachedForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const memberId =
      typeof b.memberId === 'string' && b.memberId ? b.memberId : ctx.device.memberId;
    return this.report.getReport(
      ctx.device.memberId,
      memberId,
      typeof b.from === 'string' ? b.from : undefined,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
        date: typeof b.date === 'string' ? b.date : undefined,
      },
    );
  }

  @Post('digest-cached')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Read the team digest with its computed insights and deltas — the device twin of ' +
      'POST /team-digest. Manager/admin only.',
  })
  digestCachedForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.getDigest(
      ctx.device.memberId,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
      ctx.role,
    );
  }

  @Post('prep-cached')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary: 'Read a 1:1 prep card — the device twin of POST /one-on-one.',
  })
  prepCachedForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.getPrep(
      ctx.device.memberId,
      typeof b.memberId === 'string' ? b.memberId : ctx.device.memberId,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
    );
  }

  @Post('one-pager-cached')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'The forwardable one-pager markdown — the device twin of POST /one-pager. Manager/admin only.',
  })
  onePagerForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.getOnePager(
      ctx.device.memberId,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
      ctx.role,
    );
  }

  @Post('adjust-item-device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Override an impact score, acknowledge a win, or mark an insight handled — the device twin ' +
      'of POST /adjust-item. Manager/admin only.',
  })
  adjustItemForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.adjustItem(
      ctx.device.memberId,
      {
        memberId: typeof b.memberId === 'string' ? b.memberId : undefined,
        itemTitle: typeof b.itemTitle === 'string' ? b.itemTitle : undefined,
        insightKey: typeof b.insightKey === 'string' ? b.insightKey : undefined,
        windowFrom: typeof b.windowFrom === 'string' ? b.windowFrom : undefined,
        impact: typeof b.impact === 'number' ? b.impact : undefined,
        acknowledge: b.acknowledge === true,
        handled: b.handled === true,
      },
      ctx.role,
    );
  }

  @Post('report-evidence')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Prepare the calling member's OWN work report for on-device generation — returns the exact " +
      'prompt to run on their Claude Code CLI, or a skip verdict (up_to_date / insufficient). ' +
      "Window params ride in the signed envelope's body (from, to, window).",
  })
  reportEvidenceForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.prepareReport(ctx.device.memberId, ctx.device.memberId, {
      from: typeof b.from === 'string' ? b.from : undefined,
      to: typeof b.to === 'string' ? b.to : undefined,
      label: typeof b.window === 'string' ? b.window : undefined,
    });
  }

  @Post('report-push')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Store a work report the calling member's device generated. A device may push only its OWN " +
      "member's report. The report JSON rides in the signed envelope's body under `report`.",
  })
  reportPushForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.saveReport(
      ctx.device.memberId,
      ctx.device.memberId,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
      b.report,
      typeof b.model === 'string' ? b.model : undefined,
    );
  }

  @Post('prep-evidence')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Prepare ONE member's 1:1 card for on-device generation — the server picks whose card is " +
      'most out of date, so the device never names a member. Manager/admin devices only.',
  })
  prepEvidenceForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.preparePrep(
      ctx.device.memberId,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
      ctx.role,
    );
  }

  @Post('prep-push')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Store a 1:1 prep card a manager's device generated (see prep-evidence). The card JSON " +
      "rides in the signed envelope's body under `prep`, with the target under `memberId`.",
  })
  prepPushForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.savePushedPrep(
      ctx.device.memberId,
      typeof b.memberId === 'string' ? b.memberId : '',
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
      b.prep,
      typeof b.model === 'string' ? b.model : undefined,
      ctx.role,
    );
  }

  @Post('doc-evidence')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Prepare ONE project doc (PRD or decision log) for on-device generation — the server picks ' +
      'the stalest (project, kind) among the calling member’s own projects, or honours an ' +
      'explicit projectKey/kind/force from the signed envelope body (the manual Refresh).',
  })
  docEvidenceForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.doc.prepareDoc(
      ctx.device.memberId,
      {
        projectKey: typeof b.projectKey === 'string' ? b.projectKey : undefined,
        kind: b.kind === 'prd' || b.kind === 'decisions' ? b.kind : undefined,
        force: b.force === true,
      },
      ctx.role,
    );
  }

  @Post('doc-push')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Store a project doc the calling member’s device generated (see doc-evidence). The doc ' +
      "JSON rides in the signed envelope's body under `doc`. Project members only.",
  })
  async docPushForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const saved = await this.doc.saveDoc(
      ctx.device.memberId,
      typeof b.projectKey === 'string' ? b.projectKey : '',
      b.kind === 'decisions' ? 'decisions' : 'prd',
      b.doc,
      typeof b.model === 'string' ? b.model : undefined,
      'device',
      ctx.role,
    );
    // Null = the payload changed nothing (e.g. no new decisions) — a quiet
    // no-op the device treats as covered, not an error to retry.
    return { stored: saved !== null, rev: saved?.rev ?? null };
  }

  @Throttle({ default: { limit: THROTTLE_CONTEXT_LIMIT, ttl: THROTTLE_CONTEXT_TTL_MS } })
  @Post('doc-cached')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-docs — same door, same fields.' })
  docCachedForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const projectKey = typeof b.projectKey === 'string' ? b.projectKey : '';
    return measuredRead({ route: 'doc-cached', actorId: ctx.device.memberId, projectKey }, () =>
      this.doc.getDocs(ctx.device.memberId, projectKey, ctx.role),
    );
  }

  @Post('doc-review')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of project-doc-review.' })
  docReviewForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.doc.setReviewed(
      ctx.device.memberId,
      typeof b.projectKey === 'string' ? b.projectKey : '',
      b.kind === 'decisions' ? 'decisions' : 'prd',
      b.reviewed !== false,
      ctx.role,
    );
  }

  @Post('digest-evidence')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      'Prepare the TEAM digest for on-device generation. Manager/admin devices only — the digest ' +
      'spans members a plain member cannot see, so the service refuses to build a prompt for one. ' +
      'This is the device half of the device-first/server-fallback pair.',
  })
  digestEvidenceForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.prepareDigest(
      ctx.device.memberId,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
      ctx.role,
    );
  }

  @Post('digest-push')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Store a team digest a manager's device generated (see digest-evidence). The digest JSON " +
      "rides in the signed envelope's body under `digest`.",
  })
  digestPushForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    return this.report.saveDigest(
      ctx.device.memberId,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
      b.digest,
      typeof b.model === 'string' ? b.model : undefined,
      ctx.role,
    );
  }

  @Post('story-evidence')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Prepare the calling member's OWN progress story for on-device generation — returns the " +
      'EXACT prompt to run on their Claude Code CLI (same format as the server path), or a skip ' +
      "verdict (up_to_date / insufficient). No shared key is used; the member's own Claude " +
      "generates it. Window params ride in the signed envelope's body (from, to, window).",
  })
  storyEvidenceForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    // Self-only: a device prepares/generates a story only about its OWN member.
    return this.story.prepareForPush(ctx.device.memberId, ctx.device.memberId, {
      from: typeof b.from === 'string' ? b.from : undefined,
      to: typeof b.to === 'string' ? b.to : undefined,
      label: typeof b.window === 'string' ? b.window : undefined,
    });
  }

  @Post('story-push')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Store a progress story the calling member's device generated on its own Claude (see " +
      "story-evidence). A device may push only its OWN member's story. Narrative + window + " +
      "evidence counts ride in the signed envelope's body (narrative, from, to, window, counts, model).",
  })
  storyPushForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const counts =
      b.counts && typeof b.counts === 'object'
        ? (b.counts as Partial<{ sessions: number; checkins: number; checkinCalls: number }>)
        : undefined;
    return this.story.savePushed(
      ctx.device.memberId,
      ctx.device.memberId,
      {
        from: typeof b.from === 'string' ? b.from : undefined,
        to: typeof b.to === 'string' ? b.to : undefined,
        label: typeof b.window === 'string' ? b.window : undefined,
      },
      typeof b.narrative === 'string' ? b.narrative : '',
      counts,
      typeof b.model === 'string' ? b.model : undefined,
    );
  }

  @Post('call-session')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({
    summary:
      "Mint a WebRTC token for the calling member's own omniagent (lazily provisioning the " +
      'agent + knowledge base on first use). The Napster API key never leaves this server. ' +
      "Optional per-call instructions ride in the signed envelope's body.instructions.",
  })
  callSession(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    return this.napsterProvisioning.createCallSession(ctx, dto.body ?? {});
  }

  // ── omniagent tool webhooks ─────────────────────────────────────────────
  // Called by the Napster platform (explicit-flow tools) mid-conversation.
  // Authenticated by the static x-rope-tool-key header configured on the tool,
  // not by device signature. Bodies are lenient (wire shape not fully pinned
  // down), so they take a raw object rather than a closed-shape DTO.

  @Post('tools/context')
  @Public()
  @UseGuards(ToolKeyGuard)
  @ApiOperation({
    summary:
      "Tool webhook: get_member_context — the member's live brief (recent check-ins, open " +
      'blockers, current work) Edo pulls at the start of a check-in call.',
  })
  toolContext(@Body() body: Record<string, unknown>) {
    return this.ropeteam.toolMemberContext(body ?? {});
  }

  @Post('tools/save-checkin')
  @Public()
  @UseGuards(ToolKeyGuard)
  @ApiOperation({
    summary:
      'Tool webhook: save_checkin — Edo writes the structured check-in (done/today/blockers/' +
      'wins) directly at the end of the call.',
  })
  toolSaveCheckin(@Body() body: Record<string, unknown>) {
    return this.ropeteam.toolSaveCheckin(body ?? {});
  }

  // ── knowledge-base file serving ─────────────────────────────────────────

  @Get('kb-files/:memberId/:file')
  @Public()
  @ApiOperation({
    summary:
      "One member's knowledge digest (profile / activity / checkin-history), regenerated " +
      'from the snapshot at fetch time. Fetched by the Napster platform during KB ingestion; ' +
      'authenticated by a short-lived HMAC capability URL, not a session.',
  })
  async kbFile(
    @Param('memberId') memberId: string,
    @Param('file') file: string,
    @Query('exp') exp: string,
    @Query('sig') sig: string,
    @Res() res: Response, // raw response — markdown must not be JSON-wrapped
  ): Promise<void> {
    const docType = file.replace(/\.md$/, '') as KbDocType;
    if (!KB_DOC_TYPES.includes(docType)) throw new NotFoundException('Unknown digest type');
    if (!this.kbSync.verifySignature(memberId, docType, Number(exp), sig ?? '')) {
      throw new ForbiddenException('Bad or expired signature');
    }
    const md = await this.kbSync.renderDoc(memberId, docType);
    res.type('text/markdown; charset=utf-8').send(md);
  }
}
