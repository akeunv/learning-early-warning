import {
  Controller,
  Get,
  Inject,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DATABASE, type Database } from '../database/database.module.js';
import {
  LEARNING_EVENT_QUEUE,
  type LearningEventQueue,
  pingQueue,
} from '../learning-events/learning-event-queue.js';

export interface HealthStatus {
  status: 'ok';
}

/**
 * Liveness and readiness probes for the container runtime. Readiness checks
 * what the API itself uses: PostgreSQL and the Redis of the event queue.
 * MongoDB belongs to the worker, so the API does not check it.
 */
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(LEARNING_EVENT_QUEUE) private readonly queue: LearningEventQueue,
  ) {}

  @Get('live')
  live(): HealthStatus {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(): Promise<HealthStatus> {
    await this.check('The database is not reachable.', () =>
      this.database.execute(sql`select 1`),
    );
    await this.check('The event queue is not reachable.', () =>
      pingQueue(this.queue),
    );
    return { status: 'ok' };
  }

  private async check(
    message: string,
    probe: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await probe();
    } catch (error) {
      this.logger.warn(
        `Readiness check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException(message);
    }
  }
}
