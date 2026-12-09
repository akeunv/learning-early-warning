import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import type { Collection } from 'mongodb';
import type { Database } from '../database/database.module.js';
import { aggregationRun } from '../database/schema.js';
import type { StoredLearningEvent } from '../learning-events/learning-event-store.js';

export const NIGHTLY_AGGREGATION_QUEUE_NAME = 'nightly-aggregation';
export const NIGHTLY_AGGREGATION_SCHEDULER_ID = 'nightly-aggregation';

/** Every day at 02:00 UTC, for the UTC day before. */
export const NIGHTLY_AGGREGATION_CRON = '0 2 * * *';

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const logger = new Logger('NightlyAggregation');

export interface AggregationDependencies {
  events: Collection<StoredLearningEvent>;
  database: Database;
  clock: { now(): Date };
}

export interface AggregationResult {
  activityDate: string;
  eventsRead: number;
  rowsWritten: number;
  eventsSkipped: number;
}

/** One row of the MongoDB pipeline: the clicks of a learner on a material. */
interface DailyCount {
  learnerId: string;
  materialId: string;
  clickCount: number;
}

/** The UTC day before `now`, as YYYY-MM-DD. */
export function previousUtcDate(now: Date): string {
  const startOfToday = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  return new Date(startOfToday - DAY_MS).toISOString().slice(0, 10);
}

/**
 * The day that a nightly job counts: the UTC day before the time the job was
 * due (`prevMillis`, which BullMQ sets on each scheduled job). Neither the
 * time it runs nor `timestamp + delay` will do: a retry waits past the due
 * time, and BullMQ replaces `delay` with the backoff delay.
 */
export function scheduledActivityDate(job: {
  timestamp: number;
  opts: { prevMillis?: number };
}): string {
  return previousUtcDate(new Date(job.opts.prevMillis ?? job.timestamp));
}

/** Start (inclusive) and end (exclusive) of a UTC day given as YYYY-MM-DD. */
export function utcDayRange(activityDate: string): { start: Date; end: Date } {
  const start = new Date(`${activityDate}T00:00:00Z`);
  if (
    !DATE_PATTERN.test(activityDate) ||
    Number.isNaN(start.getTime()) ||
    start.toISOString().slice(0, 10) !== activityDate
  ) {
    throw new Error('The date must be a calendar day as YYYY-MM-DD.');
  }
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

/**
 * Counts the events of one UTC day per learner and material and replaces that
 * day's daily_activity rows in one transaction, so a second run gives the
 * same rows. Events whose learner or material PostgreSQL does not know are
 * skipped and counted. Every run, failed or not, leaves an aggregation_run row.
 */
export async function aggregateDay(
  dependencies: AggregationDependencies,
  activityDate: string,
): Promise<AggregationResult> {
  const { start, end } = utcDayRange(activityDate);
  const { database, clock } = dependencies;
  const startedAt = clock.now();
  try {
    const result = await database.transaction(async (transaction) => {
      // Two runs of the same day (the scheduler and an operator) wait for
      // each other. Counting after the lock keeps the run that waited from
      // writing counts older than those of the run before it.
      await transaction.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`daily_activity:${activityDate}`}))`,
      );
      const counts = await countDay(dependencies.events, start, end);
      await transaction.execute(
        sql`delete from daily_activity where activity_date = ${activityDate}`,
      );
      const written = await insertKnownCounts(
        transaction,
        activityDate,
        counts,
      );
      const eventsRead = counts.reduce(
        (sum, count) => sum + count.clickCount,
        0,
      );
      const outcome: AggregationResult = {
        activityDate,
        eventsRead,
        rowsWritten: written.rows,
        eventsSkipped: eventsRead - written.events,
      };
      await transaction.insert(aggregationRun).values({
        activityDate,
        status: 'succeeded',
        startedAt,
        finishedAt: clock.now(),
        eventsRead: outcome.eventsRead,
        rowsWritten: outcome.rowsWritten,
        eventsSkipped: outcome.eventsSkipped,
      });
      return outcome;
    });
    logger.log(
      `Aggregated ${activityDate}: ${String(result.eventsRead)} events read, ${String(result.rowsWritten)} rows written, ${String(result.eventsSkipped)} events skipped.`,
    );
    return result;
  } catch (error) {
    await recordFailedRun(database, activityDate, startedAt, clock.now());
    throw error;
  }
}

/** Creates or updates the job scheduler that starts the nightly run. */
export async function scheduleNightlyAggregation(queue: Queue): Promise<void> {
  // Upserting a cron scheduler replaces its pending job with one for the next
  // time after now. A worker that starts after 02:00 would so drop the run it
  // missed, so an unchanged scheduler is left alone and its run still comes.
  const existing = await queue.getJobScheduler(
    NIGHTLY_AGGREGATION_SCHEDULER_ID,
  );
  if (existing?.pattern === NIGHTLY_AGGREGATION_CRON && existing.tz === 'UTC') {
    return;
  }
  await queue.upsertJobScheduler(
    NIGHTLY_AGGREGATION_SCHEDULER_ID,
    { pattern: NIGHTLY_AGGREGATION_CRON, tz: 'UTC' },
    {
      name: 'aggregate-previous-day',
      opts: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: { count: 30 },
      },
    },
  );
}

async function countDay(
  events: Collection<StoredLearningEvent>,
  start: Date,
  end: Date,
): Promise<DailyCount[]> {
  return events
    .aggregate<DailyCount>([
      { $match: { occurredAt: { $gte: start, $lt: end } } },
      {
        $group: {
          _id: { learnerId: '$learnerId', materialId: '$materialId' },
          clickCount: { $sum: 1 },
        },
      },
      {
        $project: {
          _id: 0,
          learnerId: '$_id.learnerId',
          materialId: '$_id.materialId',
          clickCount: 1,
        },
      },
    ])
    .toArray();
}

/**
 * Inserts the counts whose learner and material exist, in one statement that
 * takes the counts as a single JSON parameter however many there are.
 */
async function insertKnownCounts(
  transaction: Pick<Database, 'execute'>,
  activityDate: string,
  counts: DailyCount[],
): Promise<{ rows: number; events: number }> {
  if (counts.length === 0) {
    return { rows: 0, events: 0 };
  }
  const result = await transaction.execute<{
    rows: number;
    events: number;
  }>(sql`
    with input as (
      select * from jsonb_to_recordset(${JSON.stringify(counts)}::jsonb)
        as count("learnerId" uuid, "materialId" uuid, "clickCount" integer)
    ),
    inserted as (
      insert into daily_activity (learner_id, material_id, activity_date, click_count)
      select input."learnerId", input."materialId", ${activityDate}::date, input."clickCount"
      from input
      join learner on learner.id = input."learnerId"
      join material on material.id = input."materialId"
      returning click_count
    )
    select count(*)::integer as rows, coalesce(sum(click_count), 0)::integer as events
    from inserted
  `);
  const [row] = result.rows;
  return { rows: row?.rows ?? 0, events: row?.events ?? 0 };
}

async function recordFailedRun(
  database: Database,
  activityDate: string,
  startedAt: Date,
  finishedAt: Date,
): Promise<void> {
  try {
    await database.insert(aggregationRun).values({
      activityDate,
      status: 'failed',
      startedAt,
      finishedAt,
    });
  } catch (error) {
    // PostgreSQL itself may be what failed; the caller still gets the first error.
    logger.error(
      `Could not record the failed run of ${activityDate}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
