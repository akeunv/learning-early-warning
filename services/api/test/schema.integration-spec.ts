import { sql } from 'drizzle-orm';
import {
  createDatabase,
  type DatabaseConnection,
} from '../src/database/database.module.js';
import { runMigrations } from '../src/database/migrations.js';
import {
  course,
  courseRun,
  enrollment,
  learner,
  riskPrediction,
  weeklySummary,
} from '../src/database/schema.js';
import { createTestDatabase } from './support/test-database.js';

/** Returns the PostgreSQL error code that a rejected query carries. */
async function errorCodeOf(query: Promise<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return String(cause?.code);
  }
  throw new Error('Expected the query to fail.');
}

describe('Database schema (integration)', () => {
  let databaseUrl: string;
  let connection: DatabaseConnection;

  beforeAll(async () => {
    databaseUrl = await createTestDatabase();
    connection = createDatabase(databaseUrl);
  });

  afterAll(async () => {
    await connection.pool.end();
  });

  it('creates the seven domain tables, the two aggregation tables, the two prediction tables and the summary table', async () => {
    const result = await connection.database.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables
          where table_schema = 'public' order by table_name`,
    );
    expect(result.rows.map((row) => row.table_name)).toEqual([
      'aggregation_run',
      'assessment',
      'course',
      'course_run',
      'daily_activity',
      'enrollment',
      'learner',
      'material',
      'prediction_run',
      'risk_prediction',
      'submission',
      'weekly_summary',
    ]);
  });

  it('applies the migrations only once when run again', async () => {
    await expect(runMigrations(databaseUrl)).resolves.toBeUndefined();
  });

  it('rejects a second enrollment of a learner in the same course run', async () => {
    const { database } = connection;
    const [createdCourse] = await database
      .insert(course)
      .values({ code: 'C900' })
      .returning();
    const [run] = await database
      .insert(courseRun)
      .values({
        courseId: String(createdCourse?.id),
        code: '2026B',
        startDate: '2026-02-01',
        lengthDays: 240,
      })
      .returning();
    const [createdLearner] = await database
      .insert(learner)
      .values({})
      .returning();
    const row = {
      learnerId: String(createdLearner?.id),
      courseRunId: String(run?.id),
    };
    await database.insert(enrollment).values(row);

    expect(await errorCodeOf(database.insert(enrollment).values(row))).toBe(
      '23505',
    );
  });

  it('rejects an enrollment of a learner that does not exist', async () => {
    const [run] = await connection.database
      .select({ id: courseRun.id })
      .from(courseRun)
      .limit(1);

    expect(
      await errorCodeOf(
        connection.database.insert(enrollment).values({
          learnerId: '00000000-0000-4000-8000-000000000000',
          courseRunId: String(run?.id),
        }),
      ),
    ).toBe('23503');
  });

  describe('risk_prediction', () => {
    const features = {
      days_since_start: 7,
      click_count_total: 0,
      active_day_count: 0,
      click_count_last_7_days: 0,
      days_since_last_activity: 7,
    };

    async function newEnrollment(courseCode: string) {
      const { database } = connection;
      const [createdCourse] = await database
        .insert(course)
        .values({ code: courseCode })
        .returning();
      const [run] = await database
        .insert(courseRun)
        .values({
          courseId: String(createdCourse?.id),
          code: '2026B',
          startDate: '2026-02-01',
          lengthDays: 240,
        })
        .returning();
      const [createdLearner] = await database
        .insert(learner)
        .values({})
        .returning();
      const [created] = await database
        .insert(enrollment)
        .values({
          learnerId: String(createdLearner?.id),
          courseRunId: String(run?.id),
        })
        .returning();
      return {
        enrollmentId: String(created?.id),
        learnerId: String(createdLearner?.id),
        courseRunId: String(run?.id),
      };
    }

    it('rejects a second prediction for the same enrollment, cutoff date and model version', async () => {
      const row = {
        ...(await newEnrollment('C901')),
        asOfDate: '2026-02-15',
        modelVersion: 'v1',
        riskScore: 0.5,
        features,
        riskReasons: [],
      };
      await connection.database.insert(riskPrediction).values(row);

      expect(
        await errorCodeOf(
          connection.database.insert(riskPrediction).values(row),
        ),
      ).toBe('23505');
      await expect(
        connection.database
          .insert(riskPrediction)
          .values({ ...row, modelVersion: 'v2' }),
      ).resolves.toBeDefined();
    });

    it.each([-0.01, 1.01])(
      'rejects a risk score of %d, outside 0 to 1',
      async (riskScore) => {
        expect(
          await errorCodeOf(
            connection.database.insert(riskPrediction).values({
              ...(await newEnrollment(`C9${String(riskScore < 0 ? 10 : 11)}`)),
              asOfDate: '2026-02-15',
              modelVersion: 'v1',
              riskScore,
              features,
              riskReasons: [],
            }),
          ),
        ).toBe('23514');
      },
    );
  });

  describe('weekly_summary', () => {
    const summary = (riskPredictionId: string) => ({
      riskPredictionId,
      summary: 'No clicks in the last 7 days.',
      model: 'claude-haiku-5-5',
      promptVersion: 'v1',
    });

    it('rejects a second summary of the same prediction', async () => {
      const [prediction] = await connection.database
        .select({ id: riskPrediction.id })
        .from(riskPrediction)
        .limit(1);
      const row = summary(String(prediction?.id));
      await connection.database.insert(weeklySummary).values(row);

      expect(
        await errorCodeOf(
          connection.database.insert(weeklySummary).values(row),
        ),
      ).toBe('23505');
    });

    it('rejects a summary of a prediction that does not exist', async () => {
      expect(
        await errorCodeOf(
          connection.database
            .insert(weeklySummary)
            .values(summary('90000000-0000-4000-8000-000000000009')),
        ),
      ).toBe('23503');
    });
  });
});
