import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Clock } from '../common/clock.js';
import { parseIngestRequest } from './learning-event-request.js';
import {
  enqueueLearningEvents,
  LEARNING_EVENT_QUEUE,
  type LearningEventQueue,
} from './learning-event-queue.js';

export interface IngestResponse {
  accepted: number;
}

@Controller('learning-events')
export class LearningEventsController {
  private readonly logger = new Logger(LearningEventsController.name);

  constructor(
    @Inject(LEARNING_EVENT_QUEUE) private readonly queue: LearningEventQueue,
    private readonly clock: Clock,
  ) {}

  /**
   * Checks every event against the contract, and queues none if one fails.
   * The worker stores them later, so the answer is 202. If Redis fails
   * partway, some events may be queued before the 503; the client sends the
   * whole request again and the event IDs keep those from being queued twice.
   */
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async ingest(@Body() body: unknown): Promise<IngestResponse> {
    const events = parseIngestRequest(body);
    try {
      const accepted = await enqueueLearningEvents(
        this.queue,
        events,
        this.clock.now(),
      );
      return { accepted };
    } catch (error) {
      this.logger.warn(
        `Queueing failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException(
        'The event queue is not reachable. Send the events again later.',
      );
    }
  }
}
