import { Logger } from '@nestjs/common';
import { UnrecoverableError, Worker } from 'bullmq';
import {
  type LearningEventJobData,
  LEARNING_EVENT_QUEUE_NAME,
} from './learning-event.js';
import { checkLearningEvent } from './learning-event-contract.js';
import { DEFAULT_QUEUE_PREFIX } from './learning-event-queue.js';
import type { LearningEventSink, StoreResult } from './learning-event-store.js';

const logger = new Logger('LearningEventWorker');

/**
 * Handles one job: checks the event against the contract again and stores it.
 * A job that breaks the contract fails at once with an UnrecoverableError, so
 * it goes to the failed set without the retries that a store failure gets.
 */
export async function processLearningEventJob(
  data: unknown,
  sink: LearningEventSink,
): Promise<StoreResult> {
  const { event, receivedAt } = (data ?? {}) as {
    event?: unknown;
    receivedAt?: unknown;
  };
  if (
    typeof receivedAt !== 'string' ||
    Number.isNaN(new Date(receivedAt).getTime())
  ) {
    throw new UnrecoverableError('The job has no valid receivedAt.');
  }
  const check = checkLearningEvent(event);
  if (!check.valid) {
    const fields = check.errors.map((error) => error.field).join(', ');
    throw new UnrecoverableError(
      `The event breaks the contract in: ${fields}.`,
    );
  }

  const result = await sink.insert({ event: check.event, receivedAt });
  if (result === 'duplicate') {
    logger.log(`Event ${check.event.eventId} was already stored.`);
  }
  return result;
}

export interface LearningEventWorkerOptions {
  redisUrl: string;
  sink: LearningEventSink;
  prefix?: string;
  concurrency?: number;
}

/** Starts taking jobs from the learning event queue. */
export function startLearningEventWorker(
  options: LearningEventWorkerOptions,
): Worker<LearningEventJobData, StoreResult> {
  const worker = new Worker<LearningEventJobData, StoreResult>(
    LEARNING_EVENT_QUEUE_NAME,
    (job) => processLearningEventJob(job.data, options.sink),
    {
      // BullMQ sets maxRetriesPerRequest to null on this blocking connection.
      connection: { url: options.redisUrl },
      prefix: options.prefix ?? DEFAULT_QUEUE_PREFIX,
      concurrency: options.concurrency ?? 1,
    },
  );
  worker.on('error', (error) => {
    logger.warn(`Redis connection error: ${error.message}`);
  });
  worker.on('failed', (job, error) => {
    logger.warn(
      `Job ${String(job?.id)} failed on attempt ${String(job?.attemptsMade)}: ${error.message}`,
    );
  });
  return worker;
}
