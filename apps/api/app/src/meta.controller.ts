import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from './common/decorators/public.decorator.js';
import { AppConfigService } from './modules/config/config.service.js';

/**
 * Public runtime metadata the frontend reads on load. Lives under the global
 * `/api` prefix (unlike the bare `/` root route) so the SPA can reach it through
 * its dev proxy. The key field is `dataMode` — it lets the UI show demo-only
 * scaffolding (seeded join requests, mock integrations) in demo mode while
 * keeping real mode clean, without shipping two builds.
 */
@ApiTags('meta')
@Controller('meta')
export class MetaController {
  constructor(private readonly config: AppConfigService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Public runtime metadata (dataMode, env) for the frontend.' })
  meta() {
    return {
      env: this.config.env,
      dataMode: this.config.dataMode,
      dataContainer: this.config.cosmosDb.dataContainerName,
    };
  }
}
