import { Module } from '@nestjs/common';
import { CourseRunsController } from './course-runs.controller.js';

@Module({
  controllers: [CourseRunsController],
})
export class CourseRunsModule {}
