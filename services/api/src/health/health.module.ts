import { Module } from '@nestjs/common';
import { LearningEventsModule } from '../learning-events/learning-events.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [LearningEventsModule],
  controllers: [HealthController],
})
export class HealthModule {}
