import { Module } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { OrgsModule } from '../orgs/orgs.module.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { ChatController } from './chat.controller.js';
import { ChatStreamBus, InProcessChatStreamBus } from './chat-stream.bus.js';
import { ChatGateway } from './chat.gateway.js';
import { DigestAgentService } from './digest-agent.service.js';
import { ChatStreamRegistry } from './chat-stream.registry.js';
import { ChatRepository } from './chat.repository.js';
import { PostgresChatRepository } from './chat.repository.postgres.js';
import { ChatSessionRetirementListener } from './chat-session-retirement.listener.js';
import { ChatService } from './chat.service.js';
import { ThreadAccess } from './thread-access.js';
import { UnblockAgentService } from './unblock-agent.service.js';
import { WorkAgentListener } from './work-agent.listener.js';

@Module({
  imports: [UsersModule, TeamsModule, TasksModule, OrgsModule],
  controllers: [ChatController],
  providers: [
    ChatService,
    ThreadAccess,
    ChatSessionRetirementListener,
    ChatStreamRegistry,
    ChatGateway,
    DigestAgentService,
    UnblockAgentService,
    WorkAgentListener,
    // One instance today, so delivery is in-process. Swapping this provider for
    // a Redis-backed bus is the ONLY change a second instance needs.
    { provide: ChatStreamBus, useClass: InProcessChatStreamBus },
    // Backend chosen by dbDriver() — house pattern.
    {
      provide: ChatRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresChatRepository(pg);
        return new ChatRepository();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [ChatService, ThreadAccess, DigestAgentService, ChatStreamBus],
})
export class ChatModule {}
