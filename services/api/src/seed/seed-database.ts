import { sql } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
import {
  assessment,
  course,
  courseRun,
  enrollment,
  learner,
  material,
  submission,
} from '../database/schema.js';
import type { SyntheticData } from './synthetic-data.js';

export type SeedOutcome = 'inserted' | 'skipped';

/** Rows per INSERT; keeps every statement well under PostgreSQL's 65535 parameters. */
const BATCH_SIZE = 1000;
/** Serializes concurrent seed runs, for example two containers starting at once. */
const SEED_LOCK_KEY = 4_211_207;

/**
 * Writes the rows in one transaction. It leaves a database that already has
 * learners alone, unless `reset` empties the domain tables first.
 */
export async function seedDatabase(
  database: Database,
  data: SyntheticData,
  options: { reset?: boolean } = {},
): Promise<SeedOutcome> {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(${SEED_LOCK_KEY})`,
    );

    if (options.reset) {
      await transaction.execute(
        // The aggregation, prediction and summary tables go too: their rows
        // refer to the learners, enrollments and materials removed here.
        sql`truncate table weekly_summary, prediction_run, risk_prediction, daily_activity, aggregation_run, submission, assessment, material, enrollment, learner, course_run, course`,
      );
    } else {
      const [existing] = await transaction
        .select({ id: learner.id })
        .from(learner)
        .limit(1);
      if (existing) {
        return 'skipped';
      }
    }

    await inBatches(data.courses, (rows) =>
      transaction.insert(course).values(rows),
    );
    await inBatches(data.courseRuns, (rows) =>
      transaction.insert(courseRun).values(rows),
    );
    await inBatches(data.learners, (rows) =>
      transaction.insert(learner).values(rows),
    );
    await inBatches(data.enrollments, (rows) =>
      transaction.insert(enrollment).values(rows),
    );
    await inBatches(data.materials, (rows) =>
      transaction.insert(material).values(rows),
    );
    await inBatches(data.assessments, (rows) =>
      transaction.insert(assessment).values(rows),
    );
    await inBatches(data.submissions, (rows) =>
      transaction.insert(submission).values(rows),
    );
    return 'inserted';
  });
}

async function inBatches<T>(
  rows: T[],
  write: (batch: T[]) => Promise<unknown>,
): Promise<void> {
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    await write(rows.slice(start, start + BATCH_SIZE));
  }
}
