import {
  Body,
  Controller,
  HttpCode,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { PredictionRunMetricsInterceptor } from './prediction-metrics.js';
import { StartPredictionRunRequest } from './prediction-run-request.js';
import {
  type PredictionRunResult,
  PredictionRunsService,
} from './prediction-runs.service.js';

@Controller('prediction-runs')
export class PredictionRunsController {
  constructor(private readonly predictionRuns: PredictionRunsService) {}

  /**
   * Predicts every learner of a course run for a cutoff date and records the
   * predictions. The run finishes before the response, so the status is 200;
   * the same request again adds no prediction (ADR 0022).
   */
  @Post()
  @HttpCode(200)
  @UseInterceptors(PredictionRunMetricsInterceptor)
  async start(
    @Body() body: StartPredictionRunRequest,
  ): Promise<PredictionRunResult> {
    return this.predictionRuns.run(body.courseRunId, body.asOfDate);
  }
}
