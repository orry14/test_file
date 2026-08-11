import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from './common/decorators/public.decorator.js';
import { AppConfigService } from './modules/config/config.service.js';

@ApiTags('root')
@Controller()
export class AppController {
  constructor(private readonly config: AppConfigService) {}

  @Public()
  @Get()
  root() {
    const driver = this.config.dbDriver();
    return {
      name: 'ropeteam-api',
      status: 'ok',
      // `dataMode` makes it obvious at a glance whether this instance is
      // serving dummy (demo) or real data — so nobody demos on real by mistake.
      env: this.config.env,
      dataMode: this.config.dataMode,
      // Report the store the repositories are ACTUALLY bound to — the one field
      // an operator checks to confirm a deploy is pointed at the right data.
      dbDriver: driver,
      dataStore: driver === 'postgres' ? this.config.dataTable : 'in-memory (not persistent)',
      docs: '/api/docs',
    };
  }
}
