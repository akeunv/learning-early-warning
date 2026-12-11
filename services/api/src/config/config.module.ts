import { Global, Module } from '@nestjs/common';
import { Clock } from '../common/clock.js';
import { DATABASE_URL } from '../database/database.module.js';
import { APP_CONFIG, type AppConfig, loadAppConfig } from './app-config.js';

/** Settings and the clock, available to every module. */
@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadAppConfig() },
    {
      provide: DATABASE_URL,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => config.databaseUrl,
    },
    Clock,
  ],
  exports: [APP_CONFIG, DATABASE_URL, Clock],
})
export class ConfigModule {}
