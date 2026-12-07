import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  CreateEnrollmentRequest,
  CreateSubmissionRequest,
} from './learner-requests.js';
import {
  type CourseRunProgress,
  type EnrollmentView,
  LearnersService,
  type MaterialView,
  type SubmissionView,
} from './learners.service.js';

/**
 * The learner API. The learner is named in the path; the service has no
 * authentication yet (see the README's limitations).
 */
@Controller('learners/:learnerId')
export class LearnersController {
  constructor(private readonly learners: LearnersService) {}

  @Post('enrollments')
  enroll(
    @Param('learnerId', ParseUUIDPipe) learnerId: string,
    @Body() request: CreateEnrollmentRequest,
  ): Promise<EnrollmentView> {
    return this.learners.enroll(learnerId, request.courseRunId);
  }

  @Get('enrollments')
  listEnrollments(
    @Param('learnerId', ParseUUIDPipe) learnerId: string,
  ): Promise<EnrollmentView[]> {
    return this.learners.listEnrollments(learnerId);
  }

  @Get('course-runs/:courseRunId/materials')
  listMaterials(
    @Param('learnerId', ParseUUIDPipe) learnerId: string,
    @Param('courseRunId', ParseUUIDPipe) courseRunId: string,
  ): Promise<MaterialView[]> {
    return this.learners.listMaterials(learnerId, courseRunId);
  }

  @Post('submissions')
  submit(
    @Param('learnerId', ParseUUIDPipe) learnerId: string,
    @Body() request: CreateSubmissionRequest,
  ): Promise<SubmissionView> {
    return this.learners.submit(learnerId, request.assessmentId);
  }

  @Get('course-runs/:courseRunId/progress')
  progress(
    @Param('learnerId', ParseUUIDPipe) learnerId: string,
    @Param('courseRunId', ParseUUIDPipe) courseRunId: string,
  ): Promise<CourseRunProgress> {
    return this.learners.progress(learnerId, courseRunId);
  }
}
