// Adds the weekly summary job of one prediction run again (ADR 0032), for
// example after refused or malformed responses or a job that failed every
// attempt. The worker then writes only the summaries still missing.
//
// Purpose:    operator command; needs ANTHROPIC_API_KEY on the worker for the
//             job to run.
// Parameters: --prediction-run <id>  the run record's ID (prediction_run.id)
//             Reads REDIS_URL from the environment or a .env file.
// Example:    docker compose exec worker node dist/cli/summarize.js --prediction-run 0193...
import { ConsoleLogger, Logger } from '@nestjs/common';
import { parseArgs } from 'node:util';
import { loadWorkerConfig } from '../config/app-config.js';
import {
  openWeeklySummaryQueue,
  requeueWeeklySummary,
} from '../weekly-summaries/weekly-summary-job.js';

// The queue logs Redis errors; this makes those lines JSON too.
Logger.overrideLogger(new ConsoleLogger({ json: true }));
const logger = new Logger('Summarize');

try {
  const { values } = parseArgs({
    options: { 'prediction-run': { type: 'string' } },
  });
  const predictionRunId = values['prediction-run'];
  if (predictionRunId === undefined || predictionRunId === '') {
    throw new Error('--prediction-run <id> is required.');
  }
  const queue = openWeeklySummaryQueue(loadWorkerConfig().redisUrl);
  try {
    const outcome = await requeueWeeklySummary(queue, predictionRunId);
    logger.log(
      outcome === 'added'
        ? `Added the weekly summary job of prediction run ${predictionRunId}.`
        : `The weekly summary job of prediction run ${predictionRunId} is still in the queue.`,
    );
  } finally {
    await queue.close();
  }
} catch (error) {
  logger.error(
    'Adding the weekly summary job failed.',
    error instanceof Error ? error.stack : String(error),
  );
  process.exitCode = 1;
}
