import { Global, Module } from '@nestjs/common';
import { Clock } from '../common/clock.js';
import { APP_CONFIG, loadAppConfig } from './app-config.js';

/** Settings and the clock, available to every module. */
@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadAppConfig() },
    Clock,
  ],
  exports: [APP_CONFIG, Clock],
})
export class ConfigModule {}
