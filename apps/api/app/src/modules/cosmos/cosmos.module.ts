import { Global, Module } from '@nestjs/common';
import { CosmosBaseRepository } from './cosmos-base.repository.js';
import { CosmosService } from './cosmos.service.js';

/**
 * Global Cosmos plumbing — domain repositories inject `CosmosBaseRepository`
 * and never need to import this module explicitly.
 */
@Global()
@Module({
  providers: [CosmosService, CosmosBaseRepository],
  exports: [CosmosService, CosmosBaseRepository],
})
export class CosmosModule {}
