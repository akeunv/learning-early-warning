import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { inject } from 'vitest';
import {
  createDatabase,
  type DatabaseConnection,
} from '../src/database/database.module.js';
import {
  aggregationRun,
  dailyActivity,
  enrollment,
  learner,
  material,
  predictionRun,
  riskPrediction,
} from '../src/database/schema.js';
import {
  type RiskModel,
  riskReasons,
  riskScore,
} from '../src/model-service/risk-model.js';
import { openWeeklySummaryQueue } from '../src/weekly-summaries/weekly-summary-job.js';
import { ids, insertFixtures } from './support/fixtures.js';
import { createModelServiceTestApp } from './support/model-service-test-app.js';
import { testQueuePrefix } from './support/test-app.js';
import { createTestDatabase } from './support/test-database.js';

const model = (
  JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        '../../../contracts/risk-model/examples/scoring.json',
      ),
      'utf8',
    ),
  ) as { model: RiskModel }
).model;

// The open run starts on 2026-02-01, so 2026-02-15 is day 14.
const AS_OF_DATE = '2026-02-15';
// After every cutoff date of the tests, day 70 included.
const NOW = new Date('2026-05-01T00:00:00Z');

const extra = {
  /** Unregistered on the cutoff date: still in the run on that date. */
  leftOnCutoffDate: '30000000-0000-4000-8000-000000000101',
  /** Registered after the cutoff date. */
  lateLearner: '30000000-0000-4000-8000-000000000102',
  /** Unregistered the day before the cutoff date: not in the run on that date. */
  leftBeforeCutoffDate: '30000000-0000-4000-8000-000000000103',
  /** Registered late on the cutoff date: in the run on that date. */
  joinedOnCutoffDate: '30000000-0000-4000-8000-000000000104',
  otherRunMaterial: '40000000-0000-4000-8000-000000000101',
} as const;

describe('Prediction run API (e2e)', () => {
  let app: INestApplication<App>;
  let connection: DatabaseConnection;
  let databaseUrl: string;
  const queuePrefix = testQueuePrefix();

  beforeAll(async () => {
    databaseUrl = await createTestDatabase();
    connection = createDatabase(databaseUrl);
    const { database } = connection;
    await insertFixtures(database);
    await database
      .insert(learner)
      .values([
        { id: extra.leftOnCutoffDate },
        { id: extra.lateLearner },
        { id: extra.leftBeforeCutoffDate },
        { id: extra.joinedOnCutoffDate },
      ]);
    await database.insert(enrollment).values([
      {
        learnerId: extra.leftOnCutoffDate,
        courseRunId: ids.openRun,
        registeredAt: new Date('2026-01-20T00:00:00Z'),
        unregisteredAt: new Date('2026-02-15T08:00:00Z'),
      },
      {
        learnerId: extra.lateLearner,
        courseRunId: ids.openRun,
        registeredAt: new Date('2026-02-16T00:00:00Z'),
      },
      {
        learnerId: extra.leftBeforeCutoffDate,
        courseRunId: ids.openRun,
        registeredAt: new Date('2026-01-20T00:00:00Z'),
        unregisteredAt: new Date('2026-02-14T23:59:00Z'),
      },
      {
        learnerId: extra.joinedOnCutoffDate,
        courseRunId: ids.openRun,
        registeredAt: new Date('2026-02-15T20:00:00Z'),
      },
    ]);
    await database.insert(material).values({
      id: extra.otherRunMaterial,
      courseRunId: ids.otherRun,
      activityType: 'resource',
      title: 'Other run reading',
    });
    const click = (
      activityDate: string,
      clickCount: number,
      materialId: string = ids.firstMaterial,
    ) => ({
      learnerId: ids.activeLearner,
      materialId,
      activityDate,
      clickCount,
    });
    await database.insert(dailyActivity).values([
      // Before the start: both count as day 0.
      click('2026-01-25', 3),
      click('2026-01-30', 2, ids.secondMaterial),
      click('2026-02-05', 4), // day 4
      click('2026-02-08', 1), // day 7, the first day of the last week
      click('2026-02-12', 0, ids.secondMaterial), // no clicks: not an active day
      click('2026-02-14', 6), // day 13, the day before the cutoff date
      click('2026-02-15', 100), // the cutoff date: not used
      click('2026-02-10', 50, extra.otherRunMaterial), // another course run
    ]);
    // The nightly aggregation of the day before each accepted cutoff date.
    const aggregated = (
      activityDate: string,
      status: 'succeeded' | 'failed',
    ) => ({
      activityDate,
      status,
      startedAt: new Date(`${activityDate}T23:59:00Z`),
      finishedAt: new Date(`${activityDate}T23:59:30Z`),
    });
    await database
      .insert(aggregationRun)
      .values([
        aggregated('2026-02-07', 'succeeded'),
        aggregated('2026-02-14', 'succeeded'),
        aggregated('2026-04-11', 'succeeded'),
        aggregated('2026-02-28', 'failed'),
      ]);
    app = await createModelServiceTestApp(databaseUrl, model, NOW, {
      queuePrefix,
    });
  });

  afterAll(async () => {
    await app.close();
    await connection.pool.end();
  });

  function startRun(body: object) {
    return request(app.getHttpServer()).post('/prediction-runs').send(body);
  }

  async function predictionsOf(asOfDate: string) {
    return connection.database
      .select()
      .from(riskPrediction)
      .where(eq(riskPrediction.asOfDate, asOfDate))
      .orderBy(asc(riskPrediction.learnerId));
  }

  describe('POST /prediction-runs', () => {
    it('predicts every learner enrolled on the cutoff date', async () => {
      const response = await startRun({
        courseRunId: ids.openRun,
        asOfDate: AS_OF_DATE,
      }).expect(200);

      expect(response.body).toEqual({
        courseRunId: ids.openRun,
        asOfDate: AS_OF_DATE,
        daysSinceStart: 14,
        modelVersion: model.modelVersion,
        learnerCount: 4,
        newPredictionCount: 4,
      });
      expect(
        (await predictionsOf(AS_OF_DATE)).map((row) => row.learnerId),
      ).toEqual([
        ids.activeLearner,
        ids.submittingLearner,
        extra.leftOnCutoffDate,
        extra.joinedOnCutoffDate,
      ]);
    });

    it('computes the features from the activity before the cutoff date only', async () => {
      const rows = await predictionsOf(AS_OF_DATE);
      const active = rows.find((row) => row.learnerId === ids.activeLearner);
      const quiet = rows.find((row) => row.learnerId === ids.submittingLearner);

      expect(active?.features).toEqual({
        days_since_start: 14,
        click_count_total: 16,
        active_day_count: 4,
        click_count_last_7_days: 7,
        days_since_last_activity: 1,
      });
      expect(quiet?.features).toEqual({
        days_since_start: 14,
        click_count_total: 0,
        active_day_count: 0,
        click_count_last_7_days: 0,
        days_since_last_activity: 14,
      });
    });

    it('records the risk score, the risk reasons and the row details', async () => {
      const rows = await predictionsOf(AS_OF_DATE);
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        const { features } = row;
        expect(row.riskScore).toBeCloseTo(riskScore(model, features), 12);
        expect(row.riskReasons).toEqual(riskReasons(model, features));
        expect(row.courseRunId).toBe(ids.openRun);
        expect(row.modelVersion).toBe(model.modelVersion);
      }
    });

    it('adds no prediction when the same request comes again', async () => {
      const response = await startRun({
        courseRunId: ids.openRun,
        asOfDate: AS_OF_DATE,
      }).expect(200);

      expect(response.body).toMatchObject({
        learnerCount: 4,
        newPredictionCount: 0,
      });
      expect(await predictionsOf(AS_OF_DATE)).toHaveLength(4);
    });

    it('records every run, the repeated one too', async () => {
      const runs = await connection.database
        .select()
        .from(predictionRun)
        .where(eq(predictionRun.asOfDate, AS_OF_DATE))
        .orderBy(asc(predictionRun.finishedAt));

      expect(runs).toMatchObject([
        {
          courseRunId: ids.openRun,
          modelVersion: model.modelVersion,
          learnerCount: 4,
          newPredictionCount: 4,
        },
        { learnerCount: 4, newPredictionCount: 0 },
      ]);
      for (const row of runs) {
        expect(row.finishedAt.getTime()).toBeGreaterThanOrEqual(
          row.startedAt.getTime(),
        );
      }
    });

    it.each([
      ['2026-02-08', 7],
      ['2026-04-12', 70],
    ])('accepts the cutoff date %s, day %d', async (asOfDate, day) => {
      const response = await startRun({
        courseRunId: ids.openRun,
        asOfDate,
      }).expect(200);
      expect(response.body).toMatchObject({ daysSinceStart: day });
    });

    it.each([
      ['2026-02-07', 6],
      ['2026-04-13', 71],
      ['2026-01-15', -17],
    ])(
      'rejects the cutoff date %s, day %d, with 422',
      async (asOfDate, day) => {
        const response = await startRun({
          courseRunId: ids.openRun,
          asOfDate,
        }).expect(422);
        expect(response.headers['content-type']).toMatch(
          /^application\/problem\+json/,
        );
        expect(response.body).toMatchObject({
          status: 422,
          detail: `The cutoff date ${asOfDate} is day ${String(day)} of the course run; predictions cover day 7 to day 70.`,
        });
      },
    );

    it('rejects an unknown course run with 404', async () => {
      const response = await startRun({
        courseRunId: ids.unknown,
        asOfDate: AS_OF_DATE,
      }).expect(404);
      expect(response.body).toMatchObject({
        status: 404,
        detail: `Course run ${ids.unknown} does not exist.`,
      });
    });

    it.each([
      ['no aggregation run', '2026-02-22', '2026-02-21'],
      ['only a failed aggregation run', '2026-03-01', '2026-02-28'],
    ])(
      'rejects a cutoff date whose previous day has %s with 409',
      async (_case, asOfDate, previousDay) => {
        const response = await startRun({
          courseRunId: ids.openRun,
          asOfDate,
        }).expect(409);
        expect(response.body).toMatchObject({
          status: 409,
          detail: `The nightly aggregation of ${previousDay} has not succeeded, so the activity before ${asOfDate} is not complete.`,
        });
        expect(await predictionsOf(asOfDate)).toEqual([]);
      },
    );

    it.each([
      [
        'an invalid course run ID',
        { courseRunId: 'abc', asOfDate: AS_OF_DATE },
        'courseRunId',
      ],
      [
        'a date with a time',
        { courseRunId: ids.openRun, asOfDate: '2026-02-15T00:00:00Z' },
        'asOfDate',
      ],
      [
        'a date that does not exist',
        { courseRunId: ids.openRun, asOfDate: '2026-02-30' },
        'asOfDate',
      ],
      ['a missing date', { courseRunId: ids.openRun }, 'asOfDate'],
      [
        'an unknown field',
        { courseRunId: ids.openRun, asOfDate: AS_OF_DATE, force: true },
        'force',
      ],
    ])('rejects %s with 400', async (_case, body, field) => {
      const response = await startRun(body).expect(400);
      expect(
        (response.body as { errors: { field: string }[] }).errors.map(
          (error) => error.field,
        ),
      ).toContain(field);
    });
  });

  describe('POST /prediction-runs on the cutoff date itself', () => {
    // Today is 2026-02-20 (UTC), day 19 of the open run.
    let todayApp: INestApplication<App>;

    beforeAll(async () => {
      todayApp = await createModelServiceTestApp(
        databaseUrl,
        model,
        new Date('2026-02-20T12:00:00Z'),
        { queuePrefix },
      );
    });

    afterAll(async () => {
      await todayApp.close();
    });

    function startTodayRun(asOfDate: string) {
      return request(todayApp.getHttpServer())
        .post('/prediction-runs')
        .send({ courseRunId: ids.openRun, asOfDate });
    }

    it('rejects a cutoff date after today with 422', async () => {
      const response = await startTodayRun('2026-02-21').expect(422);
      expect(response.body).toMatchObject({
        status: 422,
        detail: 'The cutoff date 2026-02-21 is after today, 2026-02-20 (UTC).',
      });
    });

    it('rejects today before the aggregation of yesterday with 409', async () => {
      await startTodayRun('2026-02-20').expect(409);
    });

    it('accepts today once the aggregation of yesterday has succeeded', async () => {
      await connection.database.insert(aggregationRun).values({
        activityDate: '2026-02-19',
        status: 'succeeded',
        startedAt: new Date('2026-02-20T00:05:00Z'),
        finishedAt: new Date('2026-02-20T00:06:00Z'),
      });
      const response = await startTodayRun('2026-02-20').expect(200);
      expect(response.body).toMatchObject({ daysSinceStart: 19 });
    });
  });

  describe('health', () => {
    it('answers the liveness probe', async () => {
      await request(app.getHttpServer())
        .get('/health/live')
        .expect(200, { status: 'ok' });
    });

    it('answers the readiness probe when PostgreSQL is reachable', async () => {
      await request(app.getHttpServer())
        .get('/health/ready')
        .expect(200, { status: 'ok' });
    });
  });

  describe('GET /metrics', () => {
    it('counts the runs by model version and outcome, and the new predictions', async () => {
      const response = await request(app.getHttpServer())
        .get('/metrics')
        .expect(200);
      const text = response.text;
      const version = model.modelVersion;

      expect(response.headers['content-type']).toMatch(/^text\/plain/);
      // Successful runs: the first run, the repeated run and the day 7 and day 70 runs.
      expect(text).toContain(
        `risk_prediction_runs_total{model_version="${version}",outcome="succeeded"} 4`,
      );
      // Rejected runs: three outside day 7 to 70, one unknown course run, two
      // without the aggregation of the day before, five invalid requests. The
      // runs of the app fixed on 2026-02-20 count in that app only.
      expect(text).toContain(
        `risk_prediction_runs_total{model_version="${version}",outcome="rejected"} 11`,
      );
      expect(text).toMatch(
        new RegExp(
          `risk_prediction_run_duration_seconds_count\\{model_version="${version.replaceAll('.', '\\.')}",outcome="succeeded"\\} 4`,
        ),
      );
      // 4 on day 14, 0 for the repeated run, 6 on day 7 (the two learners
      // who unregistered on 2026-02-10 and the one who unregistered on
      // 2026-02-14 are still in) and 4 on day 70 (the late learner and the
      // one who joined on 2026-02-15 are in, the four who unregistered are
      // out).
      expect(text).toContain(
        `risk_predictions_total{model_version="${version}"} 14`,
      );
      expect(text).toContain('process_resident_memory_bytes');
      expect(text).not.toContain(ids.activeLearner);
      // Only the successful runs left a run record: the four above and the
      // one of the app fixed on 2026-02-20.
      expect(
        await connection.database.select().from(predictionRun),
      ).toHaveLength(5);
    });
  });

  // Runs last, because the run without Redis adds a run record.
  describe('weekly summary job', () => {
    it('adds a job for every run, with the run record ID as the job ID', async () => {
      const queue = openWeeklySummaryQueue(inject('redisUrl'), queuePrefix);
      try {
        const runs = await connection.database
          .select({ id: predictionRun.id })
          .from(predictionRun);
        const jobs = await queue.getJobs(['waiting']);

        expect(runs.length).toBeGreaterThan(0);
        expect(jobs.map((job) => [job.id, job.data]).sort()).toEqual(
          runs.map((run) => [run.id, { predictionRunId: run.id }]).sort(),
        );
      } finally {
        await queue.obliterate({ force: true });
        await queue.close();
      }
    });

    it('finishes the run when Redis does not answer', async () => {
      const offlineApp = await createModelServiceTestApp(
        databaseUrl,
        model,
        NOW,
        { redisUrl: 'redis://127.0.0.1:1' },
      );
      try {
        const before = await connection.database
          .select({ id: predictionRun.id })
          .from(predictionRun);
        await request(offlineApp.getHttpServer())
          .post('/prediction-runs')
          .send({ courseRunId: ids.openRun, asOfDate: AS_OF_DATE })
          .expect(200);
        const after = await connection.database
          .select({ id: predictionRun.id })
          .from(predictionRun);
        expect(after).toHaveLength(before.length + 1);
      } finally {
        await offlineApp.close();
      }
    });
  });
});
