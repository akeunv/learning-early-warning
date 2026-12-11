import { Module } from '@nestjs/common';
import { AtRiskLearnersModule } from './at-risk-learners/at-risk-learners.module.js';
import { ConfigModule } from './config/config.module.js';
import { CourseRunsModule } from './course-runs/course-runs.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { LearnersModule } from './learners/learners.module.js';
import { LearningEventsModule } from './learning-events/learning-events.module.js';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    HealthModule,
    CourseRunsModule,
    LearnersModule,
    LearningEventsModule,
    AtRiskLearnersModule,
  ],
})
export class AppModule {}
