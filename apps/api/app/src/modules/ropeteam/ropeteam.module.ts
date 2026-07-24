import { Module } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { MailModule } from '../mail/mail.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { DeviceSignatureGuard } from './device-signature.guard.js';
import { NapsterClient } from './napster-client.js';
import { NapsterKbSyncService } from './napster-kb-sync.service.js';
import { NapsterProvisioningService } from './napster-provisioning.service.js';
import { RopeteamController } from './ropeteam.controller.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { CosmosRopeteamRepository } from './ropeteam.repository.cosmos.js';
import { PostgresRopeteamRepository } from './ropeteam.repository.postgres.js';
import { RopeteamService } from './ropeteam.service.js';
import { StoryLlmClient } from './story-llm.client.js';
import { StoryService } from './story.service.js';
import { ToolKeyGuard } from './tool-key.guard.js';

@Module({
  imports: [UsersModule, TeamsModule, MailModule],
  controllers: [RopeteamController],
  providers: [
    RopeteamService,
    StoryService,
    StoryLlmClient,
    NapsterClient,
    NapsterKbSyncService,
    NapsterProvisioningService,
    ToolKeyGuard,
    DeviceSignatureGuard,
    // Backend chosen by dbDriver() — same factory pattern across every module.
    {
      provide: RopeteamRepository,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresRopeteamRepository(pg);
        if (driver === 'cosmos') return new CosmosRopeteamRepository(cosmos);
        return new RopeteamRepository();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
  ],
  exports: [RopeteamService],
})
export class RopeteamModule {}
