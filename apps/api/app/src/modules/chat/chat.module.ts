import { Module } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { ChatController } from './chat.controller.js';
import { ChatRepository } from './chat.repository.js';
import { CosmosChatRepository } from './chat.repository.cosmos.js';
import { PostgresChatRepository } from './chat.repository.postgres.js';
import { ChatService } from './chat.service.js';

@Module({
  imports: [UsersModule, TeamsModule, TasksModule],
  controllers: [ChatController],
  providers: [
    ChatService,
    // Backend chosen by dbDriver() — house pattern.
    {
      provide: ChatRepository,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresChatRepository(pg);
        if (driver === 'cosmos') return new CosmosChatRepository(cosmos);
        return new ChatRepository();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
  ],
  exports: [ChatService],
})
export class ChatModule {}
