import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { AtRiskLearnerQuery } from './at-risk-learner-requests.js';
import {
  type AtRiskLearnerList,
  AtRiskLearnersService,
} from './at-risk-learners.service.js';

/** The tutor's list of learners who may need help (ADR 0026). No sign-in (FR-3). */
@Controller('course-runs/:courseRunId/at-risk-learners')
export class AtRiskLearnersController {
  constructor(private readonly atRiskLearners: AtRiskLearnersService) {}

  @Get()
  async list(
    @Param('courseRunId', new ParseUUIDPipe({ version: 'all' }))
    courseRunId: string,
    @Query() query: AtRiskLearnerQuery,
  ): Promise<AtRiskLearnerList> {
    return this.atRiskLearners.list(
      courseRunId,
      query.minRiskScore,
      query.limit,
    );
  }
}
