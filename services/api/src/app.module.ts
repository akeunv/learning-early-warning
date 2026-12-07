import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module.js';
import { CourseRunsModule } from './course-runs/course-runs.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { LearnersModule } from './learners/learners.module.js';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    HealthModule,
    CourseRunsModule,
    LearnersModule,
  ],
})
export class AppModule {}
