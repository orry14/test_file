import { Module } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { MailModule } from '../mail/mail.module.js';
import { OrgsModule } from '../orgs/orgs.module.js';
import { InvitesModule } from '../invites/invites.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { ChatModule } from '../chat/chat.module.js';
import { UsersModule } from '../users/users.module.js';
import { DeviceSignatureGuard } from './device-signature.guard.js';
import { NapsterClient } from './napster-client.js';
import { ShotStorageService } from './shot-storage.service.js';
import { NapsterKbSyncService } from './napster-kb-sync.service.js';
import { NapsterProvisioningService } from './napster-provisioning.service.js';
import { RopeteamController } from './ropeteam.controller.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { PostgresRopeteamRepository } from './ropeteam.repository.postgres.js';
import { RopeteamService } from './ropeteam.service.js';
import { StoryLlmClient } from './story-llm.client.js';
import { StoryService } from './story.service.js';
import { ReportLlmClient } from './report-llm.client.js';
import { ReportService } from './report.service.js';
import { ReportSweepService } from './report-sweep.service.js';
import { StorySweepService } from './story-sweep.service.js';
import { DocLlmClient } from './doc-llm.client.js';
import { DocService } from './doc.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { PathKnowledgeService } from './path-knowledge.service.js';
import { LiveOverlapService } from './live-overlap.service.js';
import { ProjectCommitsService } from './project-commits.service.js';
import { WorkAttributionService } from './work-attribution.service.js';
import { ProjectAdminService } from './project-admin.service.js';
import { ProjectFileContextService } from './project-file-context.service.js';
import { DocSweepService } from './doc-sweep.service.js';
import { CollabAlertsService } from './collab-alerts.service.js';
import { RecapService } from './recap.service.js';
import { MentionAgentService } from './mention-agent.service.js';
import { DigestMailService } from './digest-mail.service.js';
import { ToolKeyGuard } from './tool-key.guard.js';
import { ToolSessionStore } from './tool-session.store.js';

@Module({
  // OrgsModule: DeviceSignatureGuard resolves the member's per-org role from
  // the membership row after verifying the device signature — the device names
  // its org, the membership says what the member may do there.
  // InvitesModule: the desktop's "Add members" emails links through the same
  // service the web's does, so seat limits and the owner guard are one check.
  imports: [UsersModule, TeamsModule, MailModule, OrgsModule, InvitesModule, ChatModule],
  controllers: [RopeteamController],
  providers: [
    RopeteamService,
    StoryService,
    StoryLlmClient,
    ReportService,
    ReportLlmClient,
    ReportSweepService,
    StorySweepService,
    DocService,
    ProjectAccessService,
    PathKnowledgeService,
    LiveOverlapService,
    ProjectCommitsService,
    WorkAttributionService,
    ProjectAdminService,
    ProjectFileContextService,
    DocLlmClient,
    DocSweepService,
    CollabAlertsService,
    RecapService,
    MentionAgentService,
    DigestMailService,
    NapsterClient,
    ShotStorageService,
    NapsterKbSyncService,
    NapsterProvisioningService,
    ToolKeyGuard,
    ToolSessionStore,
    DeviceSignatureGuard,
    // Backend chosen by dbDriver() — same factory pattern across every module.
    {
      provide: RopeteamRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresRopeteamRepository(pg);
        return new RopeteamRepository();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  // The repository rides along for DeviceSignatureGuard: a guard named in
  // another module's @UseGuards is INSTANTIATED there, so its dependencies
  // must be visible from that module's injector, not this one's.
  exports: [RopeteamService, DeviceSignatureGuard, RopeteamRepository],
})
export class RopeteamModule {}
