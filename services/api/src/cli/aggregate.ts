// Runs the nightly aggregation for one UTC day now.
//
// Purpose:    operator command, to count a day again after late events or
//             after a learner or material was added. A second run of a day
//             replaces its rows.
// Parameters: --date YYYY-MM-DD  the UTC day (default: yesterday in UTC)
//             Reads DATABASE_URL and MONGODB_URL from the environment or a .env file.
// Example:    docker compose exec worker node dist/cli/aggregate.js --date 2026-03-01
import { ConsoleLogger, Logger } from '@nestjs/common';
import { MongoClient } from 'mongodb';
import { parseArgs } from 'node:util';
import {
  aggregateDay,
  previousUtcDate,
} from '../aggregation/nightly-aggregation.js';
import { loadWorkerConfig } from '../config/app-config.js';
import { createDatabase } from '../database/database.module.js';
import { LEARNING_EVENT_COLLECTION } from '../learning-events/learning-event-store.js';
import type { StoredLearningEvent } from '../learning-events/learning-event-store.js';

// aggregateDay logs the counts; this makes its log lines JSON as in the worker.
Logger.overrideLogger(new ConsoleLogger({ json: true }));
const logger = new Logger('Aggregate');

try {
  const { values } = parseArgs({ options: { date: { type: 'string' } } });
  const config = loadWorkerConfig();
  const mongodb = await MongoClient.connect(config.mongodbUrl);
  const { pool, database } = createDatabase(config.databaseUrl);
  try {
    await aggregateDay(
      {
        events: mongodb
          .db()
          .collection<StoredLearningEvent>(LEARNING_EVENT_COLLECTION),
        database,
        clock: { now: () => new Date() },
      },
      values.date ?? previousUtcDate(new Date()),
    );
  } finally {
    await Promise.all([mongodb.close(), pool.end()]);
  }
} catch (error) {
  logger.error(
    'Aggregation failed.',
    error instanceof Error ? error.stack : String(error),
  );
  process.exitCode = 1;
}
