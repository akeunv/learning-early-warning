import { Module } from '@nestjs/common';
import { LearningEventsModule } from '../learning-events/learning-events.module.js';
import { OperatorController } from './operator.controller.js';
import { OperatorService } from './operator.service.js';

@Module({
  imports: [LearningEventsModule],
  controllers: [OperatorController],
  providers: [OperatorService],
})
export class OperatorModule {}
