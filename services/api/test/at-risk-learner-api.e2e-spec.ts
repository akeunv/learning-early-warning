import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  createDatabase,
  type DatabaseConnection,
} from '../src/database/database.module.js';
import {
  enrollment,
  learner,
  predictionRun,
  riskPrediction,
} from '../src/database/schema.js';
import { ids, insertFixtures } from './support/fixtures.js';
import { createTestApp } from './support/test-app.js';
import { createTestDatabase } from './support/test-database.js';

const features = {
  days_since_start: 14,
  click_count_total: 0,
  active_day_count: 0,
  click_count_last_7_days: 0,
  days_since_last_activity: 14,
};
const reasons = [
  { feature: 'click_count_total' as const, value: 0 },
  { feature: 'active_day_count' as const, value: 0 },
];

/** Learners of the open run, besides the fixtures, ordered by ID. */
const extraLearners = [
  '30000000-0000-4000-8000-000000000201',
  '30000000-0000-4000-8000-000000000202',
  '30000000-0000-4000-8000-000000000203',
];

describe('At-risk learner API (e2e)', () => {
  let app: INestApplication<App>;
  let connection: DatabaseConnection;
  const enrollmentOf = new Map<string, string>();

  beforeAll(async () => {
    const databaseUrl = await createTestDatabase();
    connection = createDatabase(databaseUrl);
    const { database } = connection;
    await insertFixtures(database);
    await database.insert(learner).values(extraLearners.map((id) => ({ id })));
    await database.insert(enrollment).values(
      extraLearners.map((learnerId) => ({
        learnerId,
        courseRunId: ids.openRun,
        registeredAt: new Date('2026-01-20T00:00:00Z'),
      })),
    );
    const enrollments = await database
      .select({ id: enrollment.id, learnerId: enrollment.learnerId })
      .from(enrollment)
      .where(eq(enrollment.courseRunId, ids.openRun));
    for (const row of enrollments) {
      enrollmentOf.set(row.learnerId, row.id);
    }

    const prediction = (
      learnerId: string,
      asOfDate: string,
      modelVersion: string,
      riskScore: number,
      predictedAt: string,
    ) => ({
      enrollmentId: String(enrollmentOf.get(learnerId)),
      learnerId,
      courseRunId: ids.openRun,
      asOfDate,
      modelVersion,
      riskScore,
      features,
      riskReasons: reasons,
      predictedAt: new Date(predictedAt),
    });
    await database.insert(riskPrediction).values([
      // An older week: never in the list.
      prediction(
        ids.activeLearner,
        '2026-02-08',
        'v1',
        0.99,
        '2026-02-08T03:00:00Z',
      ),
      // The latest week, with v1 and v2. The v1 row carries the later
      // predicted_at, but the run records say that v2 ran last, and the list
      // follows the run records.
      prediction(
        ids.activeLearner,
        '2026-02-15',
        'v1',
        0.95,
        '2026-02-15T06:00:00Z',
      ),
      prediction(
        ids.activeLearner,
        '2026-02-15',
        'v2',
        0.7,
        '2026-02-15T05:00:00Z',
      ),
      prediction(
        ids.submittingLearner,
        '2026-02-15',
        'v2',
        0.9,
        '2026-02-15T05:00:00Z',
      ),
      prediction(
        extraLearners[2] ?? '',
        '2026-02-15',
        'v2',
        0.6,
        '2026-02-15T05:00:00Z',
      ),
      prediction(
        extraLearners[0] ?? '',
        '2026-02-15',
        'v2',
        0.6,
        '2026-02-15T05:00:00Z',
      ),
      prediction(
        extraLearners[1] ?? '',
        '2026-02-15',
        'v2',
        0.3,
        '2026-02-15T05:00:00Z',
      ),
    ]);
    await database
      .insert(predictionRun)
      .values([
        run('2026-02-08', 'v1', '2026-02-08T03:00:00Z'),
        run('2026-02-15', 'v1', '2026-02-15T03:00:00Z'),
        run('2026-02-15', 'v2', '2026-02-15T05:00:00Z'),
      ]);
    app = await createTestApp(databaseUrl);
  });

  afterAll(async () => {
    await app.close();
    await connection.pool.end();
  });

  function run(asOfDate: string, modelVersion: string, finishedAt: string) {
    return {
      courseRunId: ids.openRun,
      asOfDate,
      modelVersion,
      learnerCount: 5,
      newPredictionCount: 5,
      startedAt: new Date(finishedAt),
      finishedAt: new Date(finishedAt),
    };
  }

  function list(courseRunId: string, query: Record<string, string> = {}) {
    return request(app.getHttpServer())
      .get(`/course-runs/${courseRunId}/at-risk-learners`)
      .query(query);
  }

  function entry(learnerId: string, riskScore: number) {
    return {
      learnerId,
      enrollmentId: enrollmentOf.get(learnerId),
      riskScore,
      riskReasons: reasons,
    };
  }

  it('lists the learners of the latest run at or above 0.5, highest score first', async () => {
    const response = await list(ids.openRun).expect(200);

    expect(response.body).toEqual({
      courseRunId: ids.openRun,
      asOfDate: '2026-02-15',
      modelVersion: 'v2',
      // Equal scores follow the learner ID.
      learners: [
        entry(ids.submittingLearner, 0.9),
        entry(ids.activeLearner, 0.7),
        entry(extraLearners[0] ?? '', 0.6),
        entry(extraLearners[2] ?? '', 0.6),
      ],
    });
  });

  it('lists each risk reason as feature, then value', async () => {
    const response = await list(ids.openRun).expect(200);
    const [first] = (response.body as { learners: { riskReasons: object[] }[] })
      .learners;
    expect(Object.keys(first?.riskReasons[0] ?? {})).toEqual([
      'feature',
      'value',
    ]);
  });

  it('applies the risk threshold and the limit', async () => {
    const higher = await list(ids.openRun, { minRiskScore: '0.65' }).expect(
      200,
    );
    expect(
      (higher.body as { learners: { learnerId: string }[] }).learners.map(
        (row) => row.learnerId,
      ),
    ).toEqual([ids.submittingLearner, ids.activeLearner]);

    const limited = await list(ids.openRun, {
      minRiskScore: '0',
      limit: '2',
    }).expect(200);
    expect(
      (limited.body as { learners: { learnerId: string }[] }).learners.map(
        (row) => row.learnerId,
      ),
    ).toEqual([ids.submittingLearner, ids.activeLearner]);
  });

  it('keeps the cutoff date and model version when no learner reaches the threshold', async () => {
    await list(ids.openRun, { minRiskScore: '1' }).expect(200, {
      courseRunId: ids.openRun,
      asOfDate: '2026-02-15',
      modelVersion: 'v2',
      learners: [],
    });
  });

  it('answers with an empty list for a course run without predictions', async () => {
    await list(ids.otherRun).expect(200, {
      courseRunId: ids.otherRun,
      asOfDate: null,
      modelVersion: null,
      learners: [],
    });
  });

  it('answers 404 for a course run that does not exist', async () => {
    const response = await list(ids.unknown).expect(404);
    expect(response.headers['content-type']).toMatch(
      /^application\/problem\+json/,
    );
    expect(response.body).toMatchObject({
      status: 404,
      detail: `Course run ${ids.unknown} does not exist.`,
    });
  });

  it.each([
    ['minRiskScore', '1.5'],
    ['minRiskScore', '-0.1'],
    ['minRiskScore', 'abc'],
    ['minRiskScore', ''],
    ['minRiskScore', ' '],
    ['minRiskScore', '0x1'],
    ['limit', '0'],
    ['limit', '201'],
    ['limit', '1.5'],
    ['limit', ''],
    ['limit', '0x10'],
  ])('answers 400 for %s=%s', async (name, value) => {
    const response = await list(ids.openRun, { [name]: value }).expect(400);
    expect(
      (response.body as { errors: { field: string }[] }).errors.map(
        (error) => error.field,
      ),
    ).toContain(name);
  });

  it('answers 400 for a course run ID that is not a UUID', async () => {
    await list('abc').expect(400);
  });

  // Runs last, because it adds a run record.
  it('follows the run that finished last, such as a run again after a rollback', async () => {
    await connection.database
      .insert(predictionRun)
      .values(run('2026-02-15', 'v1', '2026-02-15T07:00:00Z'));

    await list(ids.openRun).expect(200, {
      courseRunId: ids.openRun,
      asOfDate: '2026-02-15',
      modelVersion: 'v1',
      learners: [entry(ids.activeLearner, 0.95)],
    });
  });
});
