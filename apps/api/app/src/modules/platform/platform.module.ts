import { Module } from '@nestjs/common';
import { OrgsModule } from '../orgs/orgs.module.js';
import { PlatformController } from './platform.controller.js';
import { PlatformOperatorGuard } from './platform.guard.js';
import { PlatformService } from './platform.service.js';

/**
 * Operator-only surface. Imports OrgsModule for the three repositories it
 * reads; owns nothing itself, so there is no storage here to get scoping wrong.
 */
@Module({
  imports: [OrgsModule],
  controllers: [PlatformController],
  providers: [PlatformService, PlatformOperatorGuard],
})
export class PlatformModule {}
