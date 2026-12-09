// The worker process: stores queued learning events in MongoDB and runs the
// nightly aggregation into PostgreSQL. It runs from the API image without
// Nest and does not listen on a port.
//
// Reads DATABASE_URL, REDIS_URL and MONGODB_URL from the environment or a .env file.
// Example: node dist/worker.js
import { ConsoleLogger, Logger } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { MongoClient } from 'mongodb';
import {
  aggregateDay,
  NIGHTLY_AGGREGATION_QUEUE_NAME,
  scheduledActivityDate,
  scheduleNightlyAggregation,
} from './aggregation/nightly-aggregation.js';
import { loadWorkerConfig } from './config/app-config.js';
import { createDatabase } from './database/database.module.js';
import { DEFAULT_QUEUE_PREFIX } from './learning-events/learning-event-queue.js';
import { LearningEventStore } from './learning-events/learning-event-store.js';
import { startLearningEventWorker } from './learning-events/learning-event-worker.js';

Logger.overrideLogger(new ConsoleLogger({ json: true }));
const logger = new Logger('Worker');

const config = loadWorkerConfig();
const mongodb = await MongoClient.connect(config.mongodbUrl);
const store = await LearningEventStore.open(mongodb.db());
const postgres = createDatabase(config.databaseUrl);
const clock = { now: () => new Date() };

const eventWorker = startLearningEventWorker({
  redisUrl: config.redisUrl,
  sink: store,
});

const aggregationQueue = new Queue(NIGHTLY_AGGREGATION_QUEUE_NAME, {
  connection: { url: config.redisUrl },
  prefix: DEFAULT_QUEUE_PREFIX,
});
// Every worker makes sure the same scheduler exists, so several workers still
// start one run a night.
await scheduleNightlyAggregation(aggregationQueue);
const aggregationWorker = new Worker(
  NIGHTLY_AGGREGATION_QUEUE_NAME,
  (job) =>
    aggregateDay(
      { events: store.collection, database: postgres.database, clock },
      scheduledActivityDate(job),
    ),
  { connection: { url: config.redisUrl }, prefix: DEFAULT_QUEUE_PREFIX },
);
const logRedisError = (error: Error): void => {
  logger.warn(`Redis connection error: ${error.message}`);
};
aggregationQueue.on('error', logRedisError);
aggregationWorker.on('error', logRedisError);
aggregationWorker.on('failed', (job, error) => {
  logger.error(
    `Nightly aggregation failed on attempt ${String(job?.attemptsMade)}: ${error.message}`,
  );
});
logger.log('Worker started.');

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) {
    return;
  }
  stopping = true;
  logger.log(`${signal} received; finishing the current jobs.`);
  // Closing a worker waits for the jobs it is running.
  await Promise.all([eventWorker.close(), aggregationWorker.close()]);
  await aggregationQueue.close();
  await Promise.all([mongodb.close(), postgres.pool.end()]);
  logger.log('Worker stopped.');
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    stop(signal).catch((error: unknown) => {
      logger.error(
        'Shutdown failed.',
        error instanceof Error ? error.stack : String(error),
      );
      process.exitCode = 1;
    });
  });
}
