import { count } from 'drizzle-orm';
import {
  createDatabase,
  type DatabaseConnection,
} from '../src/database/database.module.js';
import { enrollment, learner, submission } from '../src/database/schema.js';
import { seedDatabase } from '../src/seed/seed-database.js';
import { generateSyntheticData } from '../src/seed/synthetic-data.js';
import { createTestDatabase } from './support/test-database.js';

describe('seedDatabase (integration)', () => {
  const data = generateSyntheticData({ learnerCount: 300, seed: 3 });
  let connection: DatabaseConnection;

  async function rowCounts() {
    const { database } = connection;
    const [learners] = await database.select({ value: count() }).from(learner);
    const [enrollments] = await database
      .select({ value: count() })
      .from(enrollment);
    const [submissions] = await database
      .select({ value: count() })
      .from(submission);
    return {
      learners: learners?.value,
      enrollments: enrollments?.value,
      submissions: submissions?.value,
    };
  }

  const expectedCounts = {
    learners: data.learners.length,
    enrollments: data.enrollments.length,
    submissions: data.submissions.length,
  };

  beforeAll(async () => {
    connection = createDatabase(await createTestDatabase());
  });

  afterAll(async () => {
    await connection.pool.end();
  });

  it('inserts every generated row into an empty database', async () => {
    await expect(seedDatabase(connection.database, data)).resolves.toBe(
      'inserted',
    );
    expect(await rowCounts()).toEqual(expectedCounts);
  });

  it('skips a database that already has learners', async () => {
    await expect(seedDatabase(connection.database, data)).resolves.toBe(
      'skipped',
    );
    expect(await rowCounts()).toEqual(expectedCounts);
  });

  it('replaces the rows when asked to reset', async () => {
    await expect(
      seedDatabase(connection.database, data, { reset: true }),
    ).resolves.toBe('inserted');
    expect(await rowCounts()).toEqual(expectedCounts);
  });
});
