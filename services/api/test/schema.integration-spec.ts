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

  it('creates the seven domain tables and the two aggregation tables', async () => {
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
      'submission',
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
});
