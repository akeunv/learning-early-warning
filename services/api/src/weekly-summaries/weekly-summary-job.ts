import { Logger } from '@nestjs/common';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import { DEFAULT_MIN_RISK_SCORE } from '../at-risk-learners/at-risk-learner-requests.js';
import type { Database } from '../database/database.module.js';
import {
  DEFAULT_QUEUE_PREFIX,
  QueueUnavailableError,
  type RetryPolicy,
  waitUntilReady,
} from '../learning-events/learning-event-queue.js';
import type { FeatureValues, RiskReason } from '../model-service/risk-model.js';
import {
  checkWeeklySummaryOutput,
  WEEKLY_SUMMARY_CONTRACT_VERSION,
  weeklySummaryInputOf,
} from './weekly-summary-contract.js';
import type {
  WeeklySummaryResponse,
  WeeklySummaryWriter,
} from './weekly-summary-writer.js';

/** The queue of ADR 0032: one job per prediction run. */
export const WEEKLY_SUMMARY_QUEUE_NAME = 'weekly-summary';

/** Nest token of the queue that the model service adds jobs to. */
export const WEEKLY_SUMMARY_QUEUE = Symbol('WEEKLY_SUMMARY_QUEUE');

export interface WeeklySummaryJobData {
  predictionRunId: string;
}

export type WeeklySummaryQueue = Queue<WeeklySummaryJobData>;

/**
 * Attempts of one job. The SDK has already retried each call, so a job that
 * fails waits long enough for a rate limit or an outage to pass.
 */
export const DEFAULT_WEEKLY_SUMMARY_RETRY_POLICY: RetryPolicy = {
  attempts: 3,
  backoffDelayMs: 30_000,
};

/** Completed jobs stay this long, so that the same run is not queued again within it. */
const COMPLETED_JOB_AGE_SECONDS = 24 * 60 * 60;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const logger = new Logger('WeeklySummaryJob');

/** What one job did with the predictions it read. */
export interface WeeklySummaryJobResult {
  /** Summaries stored by this job. */
  written: number;
  /** Predictions that already had a summary: no call. */
  alreadyWritten: number;
  /** Responses that the provider refused. */
  refused: number;
  /** Responses that broke the output contract. */
  malformed: number;
}

export interface WeeklySummaryJobDependencies {
  database: Database;
  writer: WeeklySummaryWriter;
  /** The most summaries per prediction run (ADR 0032). */
  maxLearners: number;
}

interface RunRow {
  course_run_id: string;
  as_of_date: string;
  model_version: string;
}

interface CandidateRow {
  id: string;
  features: FeatureValues;
  risk_score: number;
  risk_reasons: RiskReason[];
  summarized: boolean;
}

const RUN_QUERY = `
select course_run_id, as_of_date::text as as_of_date, model_version
from prediction_run
where id = $1`;

// The run's predictions in the order of the tutor list (ADR 0026), so that
// the summaries go to the learners a tutor sees first. Parameters: $1 course
// run, $2 cutoff date, $3 model version, $4 threshold, $5 number of learners.
const CANDIDATE_QUERY = `
select prediction.id,
       prediction.features,
       prediction.risk_score,
       prediction.risk_reasons,
       summary.id is not null as summarized
from risk_prediction prediction
left join weekly_summary summary on summary.risk_prediction_id = prediction.id
where prediction.course_run_id = $1
  and prediction.as_of_date = $2::date
  and prediction.model_version = $3
  and prediction.risk_score >= $4
order by prediction.risk_score desc, prediction.learner_id
limit $5`;

// Another job of the same run may have stored the summary meanwhile.
const INSERT_QUERY = `
insert into weekly_summary (risk_prediction_id, summary, model, prompt_version)
values ($1, $2, $3, $4)
on conflict (risk_prediction_id) do nothing`;

/**
 * Writes the summaries of one prediction run: the predictions at or above the
 * tutor list's default threshold, highest first, up to maxLearners, without
 * those that have a summary. Throws an UnrecoverableError for an unknown run.
 */
export async function writeWeeklySummaries(
  dependencies: WeeklySummaryJobDependencies,
  predictionRunId: string,
): Promise<WeeklySummaryJobResult> {
  const { database, writer, maxLearners } = dependencies;
  const client = database.$client;
  if (!UUID_PATTERN.test(predictionRunId)) {
    throw new UnrecoverableError(
      `The prediction run ID ${predictionRunId} is not a UUID.`,
    );
  }
  const {
    rows: [run],
  } = await client.query<RunRow>(RUN_QUERY, [predictionRunId]);
  if (run === undefined) {
    throw new UnrecoverableError(
      `Prediction run ${predictionRunId} does not exist.`,
    );
  }
  const { rows } = await client.query<CandidateRow>(CANDIDATE_QUERY, [
    run.course_run_id,
    run.as_of_date,
    run.model_version,
    DEFAULT_MIN_RISK_SCORE,
    maxLearners,
  ]);

  const result: WeeklySummaryJobResult = {
    written: 0,
    alreadyWritten: 0,
    refused: 0,
    malformed: 0,
  };
  for (const row of rows) {
    if (row.summarized) {
      result.alreadyWritten += 1;
      continue;
    }
    const response = await writer.write(
      weeklySummaryInputOf({
        features: row.features,
        riskScore: row.risk_score,
        riskReasons: row.risk_reasons,
      }),
    );
    logCall(row.id, response);
    if (response.status === 'refused') {
      result.refused += 1;
      continue;
    }
    const summary = summaryOf(row.id, response.text);
    if (summary === undefined) {
      result.malformed += 1;
      continue;
    }
    const inserted = await client.query(INSERT_QUERY, [
      row.id,
      summary,
      response.model,
      WEEKLY_SUMMARY_CONTRACT_VERSION,
    ]);
    if ((inserted.rowCount ?? 0) > 0) {
      result.written += 1;
    } else {
      result.alreadyWritten += 1;
    }
  }
  logger.log(
    `Prediction run ${predictionRunId}: ${String(result.written)} written, ${String(result.alreadyWritten)} already written, ${String(result.refused)} refused, ${String(result.malformed)} malformed.`,
  );
  return result;
}

/** The summary of a response that passes the output contract, or undefined. */
function summaryOf(predictionId: string, text: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    logger.warn(
      `The summary of risk prediction ${predictionId} is not JSON; skipped.`,
    );
    return undefined;
  }
  const check = checkWeeklySummaryOutput(value);
  if (!check.valid) {
    logger.warn(
      `The summary of risk prediction ${predictionId} breaks the contract (${check.errors.join('; ')}); skipped.`,
    );
    return undefined;
  }
  return check.value.summary;
}

/** One line per provider call with its tokens, the measure of its cost. */
function logCall(predictionId: string, response: WeeklySummaryResponse): void {
  const { inputTokens, outputTokens } = response.usage;
  const message = `Summary call for risk prediction ${predictionId}: ${response.status}, model ${response.model}, ${String(inputTokens)} input tokens, ${String(outputTokens)} output tokens.`;
  if (response.status === 'refused') {
    logger.warn(message);
  } else {
    logger.log(message);
  }
}

/** Opens the producer side of the queue; commands fail at once while Redis is unreachable. */
export function openWeeklySummaryQueue(
  redisUrl: string,
  prefix: string = DEFAULT_QUEUE_PREFIX,
): WeeklySummaryQueue {
  const queue: WeeklySummaryQueue = new Queue(WEEKLY_SUMMARY_QUEUE_NAME, {
    connection: {
      url: redisUrl,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    },
    prefix,
  });
  queue.on('error', (error) => {
    logger.warn(`Redis connection error: ${error.message}`);
  });
  return queue;
}

/**
 * Adds the job of one prediction run, with the run record's ID as the job ID.
 * A job still in the queue is not added again. Throws QueueUnavailableError
 * while Redis is unreachable.
 */
export async function enqueueWeeklySummary(
  queue: WeeklySummaryQueue,
  predictionRunId: string,
  retryPolicy: RetryPolicy = DEFAULT_WEEKLY_SUMMARY_RETRY_POLICY,
): Promise<void> {
  await waitUntilReady(queue);
  try {
    await queue.add(
      WEEKLY_SUMMARY_QUEUE_NAME,
      { predictionRunId },
      {
        jobId: predictionRunId,
        attempts: retryPolicy.attempts,
        backoff: { type: 'exponential', delay: retryPolicy.backoffDelayMs },
        removeOnComplete: { age: COMPLETED_JOB_AGE_SECONDS },
      },
    );
  } catch (error) {
    throw new QueueUnavailableError(error);
  }
}

/**
 * Adds the job of a run again for an operator (cli/summarize.js): a finished
 * job of the run, kept for COMPLETED_JOB_AGE_SECONDS or failed, is removed
 * first, so that the new job writes the summaries still missing. A job still
 * waiting or running is left as it is.
 */
export async function requeueWeeklySummary(
  queue: WeeklySummaryQueue,
  predictionRunId: string,
  retryPolicy: RetryPolicy = DEFAULT_WEEKLY_SUMMARY_RETRY_POLICY,
): Promise<'added' | 'already-queued'> {
  await waitUntilReady(queue);
  const state = await queue.getJobState(predictionRunId);
  if (state === 'completed' || state === 'failed') {
    await queue.remove(predictionRunId);
  } else if (state !== 'unknown') {
    return 'already-queued';
  }
  await enqueueWeeklySummary(queue, predictionRunId, retryPolicy);
  return 'added';
}

export interface WeeklySummaryWorkerOptions extends WeeklySummaryJobDependencies {
  redisUrl: string;
  prefix?: string;
}

/** Starts taking jobs from the weekly summary queue, one at a time. */
export function startWeeklySummaryWorker(
  options: WeeklySummaryWorkerOptions,
): Worker<WeeklySummaryJobData, WeeklySummaryJobResult> {
  const worker = new Worker<WeeklySummaryJobData, WeeklySummaryJobResult>(
    WEEKLY_SUMMARY_QUEUE_NAME,
    (job) => writeWeeklySummaries(options, job.data.predictionRunId),
    {
      connection: { url: options.redisUrl },
      prefix: options.prefix ?? DEFAULT_QUEUE_PREFIX,
    },
  );
  worker.on('error', (error) => {
    logger.warn(`Redis connection error: ${error.message}`);
  });
  worker.on('failed', (job, error) => {
    logger.warn(
      `Weekly summary job ${String(job?.id)} failed on attempt ${String(job?.attemptsMade)}: ${error.message}`,
    );
  });
  return worker;
}
