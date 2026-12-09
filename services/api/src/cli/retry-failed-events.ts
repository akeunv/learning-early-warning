// Moves every failed learning event job back to the queue, for example after
// MongoDB was down for longer than the retries last.
//
// Purpose:    operator command; the worker then stores the events again.
// Parameters: none. Reads REDIS_URL from the environment or a .env file.
// Example:    docker compose exec worker node dist/cli/retry-failed-events.js
import { ConsoleLogger, Logger } from '@nestjs/common';
import { loadWorkerConfig } from '../config/app-config.js';
import {
  openLearningEventQueue,
  retryFailedLearningEvents,
} from '../learning-events/learning-event-queue.js';

// The queue logs Redis errors; this makes those lines JSON too.
Logger.overrideLogger(new ConsoleLogger({ json: true }));
const logger = new Logger('RetryFailedEvents');

try {
  const queue = openLearningEventQueue(loadWorkerConfig().redisUrl);
  try {
    const moved = await retryFailedLearningEvents(queue);
    logger.log(
      `Moved ${String(moved)} failed learning events back to the queue.`,
    );
  } finally {
    await queue.close();
  }
} catch (error) {
  logger.error(
    'Retrying the failed events failed.',
    error instanceof Error ? error.stack : String(error),
  );
  process.exitCode = 1;
}
