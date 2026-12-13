import { Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  type LearningEvent,
  type LearningEventJobData,
  LEARNING_EVENT_QUEUE_NAME,
} from './learning-event.js';

/** Nest token of the queue that the API adds learning events to. */
export const LEARNING_EVENT_QUEUE = Symbol('LEARNING_EVENT_QUEUE');

/** Nest token of the Redis key prefix of every queue; tests give each file its own. */
export const QUEUE_PREFIX = Symbol('QUEUE_PREFIX');

export const DEFAULT_QUEUE_PREFIX = 'learning-early-warning';

export type LearningEventQueue = Queue<LearningEventJobData>;

/** How often and how fast the worker tries an event again after a failure. */
export interface RetryPolicy {
  attempts: number;
  /** First delay; each later attempt waits twice as long as the one before. */
  backoffDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  attempts: 5,
  backoffDelayMs: 1000,
};

/** Completed jobs stay this long, so that an event sent again within it is not queued again. */
const COMPLETED_JOB_AGE_SECONDS = 24 * 60 * 60;

/**
 * BullMQ waits for Redis without a limit before its first command. The API
 * waits this long at most and then answers 503.
 */
const READY_TIMEOUT_MS = 2000;

const logger = new Logger('LearningEventQueue');

/** Redis did not answer in time; the API turns this into 503. */
export class QueueUnavailableError extends Error {
  constructor(cause?: unknown) {
    super('The queue is not reachable.', { cause });
  }
}

/**
 * Opens the producer side of the queue. Commands fail at once while Redis is
 * unreachable, so that the API can answer 503 instead of waiting.
 */
export function openLearningEventQueue(
  redisUrl: string,
  prefix: string = DEFAULT_QUEUE_PREFIX,
): LearningEventQueue {
  const queue: LearningEventQueue = new Queue(LEARNING_EVENT_QUEUE_NAME, {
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
 * Adds one job per event, with the event ID as the job ID, and returns the
 * number of events. An event whose job is still in the queue is not added again.
 */
export async function enqueueLearningEvents(
  queue: LearningEventQueue,
  events: LearningEvent[],
  receivedAt: Date,
  retryPolicy: RetryPolicy = DEFAULT_RETRY_POLICY,
): Promise<number> {
  await waitUntilReady(queue);
  try {
    await queue.addBulk(
      events.map((event) => ({
        name: event.eventType,
        data: { event, receivedAt: receivedAt.toISOString() },
        opts: {
          jobId: event.eventId,
          attempts: retryPolicy.attempts,
          backoff: { type: 'exponential', delay: retryPolicy.backoffDelayMs },
          removeOnComplete: { age: COMPLETED_JOB_AGE_SECONDS },
        },
      })),
    );
  } catch (error) {
    throw new QueueUnavailableError(error);
  }
  return events.length;
}

/**
 * Moves every failed job back to the queue with its attempts counted from
 * zero again, so each event gets the full retries, and returns how many it moved.
 */
export async function retryFailedLearningEvents(
  queue: LearningEventQueue,
): Promise<number> {
  const failed = await queue.getFailed(0, -1);
  for (const job of failed) {
    await job.retry('failed', { resetAttemptsMade: true });
  }
  return failed.length;
}

/** Jobs of the learning event queue by state, for the operator API (ADR 0030). */
export interface LearningEventJobCounts {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
}

/** Counts the jobs by state; throws QueueUnavailableError while Redis is unreachable. */
export async function countLearningEventJobs(
  queue: LearningEventQueue,
): Promise<LearningEventJobCounts> {
  await waitUntilReady(queue);
  try {
    const counts = await queue.getJobCounts(
      'waiting',
      'active',
      'delayed',
      'failed',
    );
    return {
      waiting: counts.waiting ?? 0,
      active: counts.active ?? 0,
      delayed: counts.delayed ?? 0,
      failed: counts.failed ?? 0,
    };
  } catch (error) {
    throw new QueueUnavailableError(error);
  }
}

/** Answers whether Redis responds, for the readiness check. */
export async function pingQueue(queue: LearningEventQueue): Promise<void> {
  await waitUntilReady(queue);
  try {
    // BullMQ has no public ping; any read proves that Redis answers.
    await queue.isPaused();
  } catch (error) {
    throw new QueueUnavailableError(error);
  }
}

/**
 * Waits for the queue's Redis connection for READY_TIMEOUT_MS at most, and
 * throws QueueUnavailableError after that. Other queues use it too.
 */
export async function waitUntilReady(
  queue: Pick<Queue, 'waitUntilReady'>,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new QueueUnavailableError());
    }, READY_TIMEOUT_MS);
  });
  try {
    await Promise.race([queue.waitUntilReady(), timeout]);
  } catch (error) {
    throw error instanceof QueueUnavailableError
      ? error
      : new QueueUnavailableError(error);
  } finally {
    clearTimeout(timer);
  }
}
