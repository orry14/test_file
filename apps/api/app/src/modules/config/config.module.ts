import { Global, Module } from '@nestjs/common';
import { loadAppConfig } from '../../config/env.js';
import { APP_CONFIG, AppConfigService } from './config.service.js';

@Global()
@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: () => loadAppConfig(),
    },
    AppConfigService,
  ],
  exports: [AppConfigService],
})
export class AppConfigModule {}
