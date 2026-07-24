import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { CosmosHealthIndicator } from './cosmos.health.js';
import { PostgresHealthIndicator } from './postgres.health.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [TerminusModule],
  controllers: [HealthController],
  providers: [CosmosHealthIndicator, PostgresHealthIndicator],
})
export class HealthModule {}
