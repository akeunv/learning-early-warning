import {
  Controller,
  Get,
  Logger,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { QueueUnavailableError } from '../learning-events/learning-event-queue.js';
import { PredictionRunQuery } from './operator-requests.js';
import {
  type IngestionState,
  OperatorService,
  type PredictionRunList,
} from './operator.service.js';

/** The operator API of the API process (ADR 0030). Read-only, no sign-in (FR-3). */
@Controller('operator')
export class OperatorController {
  private readonly logger = new Logger(OperatorController.name);

  constructor(private readonly operator: OperatorService) {}

  /** The learning event queue and the recent nightly aggregation runs. */
  @Get('ingestion')
  async ingestion(): Promise<IngestionState> {
    try {
      return await this.operator.ingestion();
    } catch (error) {
      if (!(error instanceof QueueUnavailableError)) {
        throw error;
      }
      this.logger.warn(`Queue state failed: ${error.message}`);
      throw new ServiceUnavailableException(
        'The event queue is not reachable.',
      );
    }
  }

  @Get('prediction-runs')
  async predictionRuns(
    @Query() query: PredictionRunQuery,
  ): Promise<PredictionRunList> {
    return this.operator.predictionRuns(query.limit);
  }
}
