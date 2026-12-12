import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  createDatabase,
  type DatabaseConnection,
} from '../src/database/database.module.js';
import { aggregationRun, predictionRun } from '../src/database/schema.js';
import { LEARNING_EVENT_QUEUE_NAME } from '../src/learning-events/learning-event.js';
import type { RiskModel } from '../src/model-service/risk-model.js';
import { ids, insertFixtures } from './support/fixtures.js';
import { createModelServiceTestApp } from './support/model-service-test-app.js';
import {
  createTestApp,
  testQueuePrefix,
  testRedisConnection,
} from './support/test-app.js';
import { createTestDatabase } from './support/test-database.js';

const PROBLEM_JSON = /^application\/problem\+json/;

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

/** One aggregation run of 2026-02-0<day>, started at 02:00 the day after. */
function aggregated(day: number, status: 'succeeded' | 'failed' = 'succeeded') {
  const activityDate = `2026-02-${String(day).padStart(2, '0')}`;
  const startedAt = new Date(
    `2026-02-${String(day + 1).padStart(2, '0')}T02:00:00Z`,
  );
  return {
    activityDate,
    status,
    startedAt,
    finishedAt: new Date(startedAt.getTime() + 1500),
    eventsRead: status === 'succeeded' ? day * 10 : null,
    rowsWritten: status === 'succeeded' ? day : null,
    eventsSkipped: status === 'succeeded' ? 0 : null,
  };
}

/** One prediction run of the open run that finished at the given time. */
function predicted(asOfDate: string, modelVersion: string, finishedAt: string) {
  return {
    courseRunId: ids.openRun,
    asOfDate,
    modelVersion,
    learnerCount: 2,
    newPredictionCount: 2,
    startedAt: new Date(new Date(finishedAt).getTime() - 500),
    finishedAt: new Date(finishedAt),
  };
}

describe('Operator API (e2e)', () => {
  let app: INestApplication<App>;
  let connection: DatabaseConnection;
  let queue: Queue;

  beforeAll(async () => {
    const databaseUrl = await createTestDatabase();
    connection = createDatabase(databaseUrl);
    const { database } = connection;
    await insertFixtures(database);
    // Eight days, the 2nd to the 9th; the 6th failed. The list keeps the last seven.
    await database
      .insert(aggregationRun)
      .values(
        [2, 3, 4, 5, 6, 7, 8, 9].map((day) =>
          aggregated(day, day === 6 ? 'failed' : 'succeeded'),
        ),
      );
    await database
      .insert(predictionRun)
      .values([
        predicted('2026-02-08', 'v1', '2026-02-08T03:00:00Z'),
        predicted('2026-02-15', 'v1', '2026-02-15T03:00:00Z'),
        predicted('2026-02-15', 'v2', '2026-02-15T05:00:00Z'),
      ]);

    const queuePrefix = testQueuePrefix();
    app = await createTestApp(databaseUrl, { queuePrefix });
    // No worker runs in this file, so the jobs stay where they are put.
    queue = new Queue(LEARNING_EVENT_QUEUE_NAME, {
      connection: testRedisConnection(),
      prefix: queuePrefix,
    });
    await queue.add('material_viewed', {}, { jobId: 'waiting-1' });
    await queue.add('material_viewed', {}, { jobId: 'waiting-2' });
    await queue.add(
      'material_viewed',
      {},
      { jobId: 'delayed-1', delay: 3_600_000 },
    );
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await app.close();
    await connection.pool.end();
  });

  const http = () => request(app.getHttpServer());

  describe('GET /operator/ingestion', () => {
    it('answers the queue counts and the last seven aggregation runs, latest first', async () => {
      const response = await http().get('/operator/ingestion').expect(200);

      expect(response.body).toEqual({
        queue: { waiting: 2, active: 0, delayed: 1, failed: 0 },
        aggregationRuns: [9, 8, 7, 6, 5, 4, 3].map((day) => {
          const run = aggregated(day, day === 6 ? 'failed' : 'succeeded');
          return {
            ...run,
            startedAt: run.startedAt.toISOString(),
            finishedAt: run.finishedAt.toISOString(),
          };
        }),
      });
    });
  });

  describe('GET /operator/prediction-runs', () => {
    const runs = () => http().get('/operator/prediction-runs');

    it('answers the prediction runs, latest first', async () => {
      const response = await runs().expect(200);

      expect(response.body).toEqual({
        predictionRuns: [
          {
            courseRunId: ids.openRun,
            asOfDate: '2026-02-15',
            modelVersion: 'v2',
            learnerCount: 2,
            newPredictionCount: 2,
            finishedAt: '2026-02-15T05:00:00.000Z',
          },
          expect.objectContaining({
            asOfDate: '2026-02-15',
            modelVersion: 'v1',
            finishedAt: '2026-02-15T03:00:00.000Z',
          }),
          expect.objectContaining({
            asOfDate: '2026-02-08',
            finishedAt: '2026-02-08T03:00:00.000Z',
          }),
        ],
      });
    });

    it('applies the limit', async () => {
      const response = await runs().query({ limit: '1' }).expect(200);
      expect(
        (
          response.body as { predictionRuns: { modelVersion: string }[] }
        ).predictionRuns.map((run) => run.modelVersion),
      ).toEqual(['v2']);
    });

    it.each(['0', '101', '1.5', '', 'abc'])(
      'answers 400 for limit=%s',
      async (limit) => {
        const response = await runs().query({ limit }).expect(400);
        expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
        expect(
          (response.body as { errors: { field: string }[] }).errors.map(
            (error) => error.field,
          ),
        ).toContain('limit');
      },
    );
  });
});

describe('Operator API without Redis (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    // Nothing listens on port 1, so every Redis command fails.
    app = await createTestApp(await createTestDatabase(), {
      redisUrl: 'redis://127.0.0.1:1',
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers 503 for the ingestion state', async () => {
    const response = await request(app.getHttpServer())
      .get('/operator/ingestion')
      .expect(503);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.body).toMatchObject({ status: 503 });
  });

  it('still answers the prediction runs, which come from PostgreSQL', async () => {
    await request(app.getHttpServer())
      .get('/operator/prediction-runs')
      .expect(200, { predictionRuns: [] });
  });
});

describe('Model service operator API (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createModelServiceTestApp(
      await createTestDatabase(),
      model,
      new Date('2026-03-01T00:00:00Z'),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers the loaded model version, training time and features', async () => {
    await request(app.getHttpServer())
      .get('/operator/model')
      .expect(200, {
        modelVersion: model.modelVersion,
        trainedAt: model.trainedAt,
        features: model.features.map((feature) => feature.name),
      });
  });
});
