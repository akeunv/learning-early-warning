import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { Worker } from 'bullmq';
import { type Db, MongoClient } from 'mongodb';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { inject } from 'vitest';
import { aggregateDay } from '../src/aggregation/nightly-aggregation.js';
import {
  createDatabase,
  type DatabaseConnection,
} from '../src/database/database.module.js';
import type { LearningEvent } from '../src/learning-events/learning-event.js';
import { LearningEventStore } from '../src/learning-events/learning-event-store.js';
import { startLearningEventWorker } from '../src/learning-events/learning-event-worker.js';
import type { RiskModel } from '../src/model-service/risk-model.js';
import { ids, insertFixtures } from './support/fixtures.js';
import { createModelServiceTestApp } from './support/model-service-test-app.js';
import { createTestApp, testQueuePrefix } from './support/test-app.js';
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

// The open run starts on 2026-02-01, so 2026-02-15 is day 14. The events
// happen on 2026-02-14, the nightly aggregation counts that day after
// midnight, and the prediction run uses the activity before 2026-02-15.
const ACTIVITY_DATE = '2026-02-14';
const AS_OF_DATE = '2026-02-15';
const NOW = new Date('2026-02-15T03:00:00Z');

function viewed(materialId: string, occurredAt: string): LearningEvent {
  return {
    eventId: randomUUID(),
    eventType: 'material_viewed',
    learnerId: ids.activeLearner,
    materialId,
    occurredAt,
    schemaVersion: 1,
  };
}

describe('Full flow from learning events to the at-risk learner list (e2e)', () => {
  let databaseUrl: string;
  let connection: DatabaseConnection;
  let client: MongoClient;
  let mongodb: Db;
  let store: LearningEventStore;
  let worker: Worker;
  let api: INestApplication<App>;
  let modelService: INestApplication<App>;

  beforeAll(async () => {
    databaseUrl = await createTestDatabase();
    connection = createDatabase(databaseUrl);
    await insertFixtures(connection.database);
    client = await MongoClient.connect(inject('mongodbUrl'));
    mongodb = client.db(`test_${randomUUID().replaceAll('-', '')}`);
    store = await LearningEventStore.open(mongodb);

    const queuePrefix = testQueuePrefix();
    api = await createTestApp(databaseUrl, { now: NOW, queuePrefix });
    worker = startLearningEventWorker({
      redisUrl: inject('redisUrl'),
      sink: store,
      prefix: queuePrefix,
    });
    modelService = await createModelServiceTestApp(databaseUrl, model, NOW);
  });

  afterAll(async () => {
    await worker.close();
    await Promise.all([api.close(), modelService.close()]);
    await connection.pool.end();
    await mongodb.dropDatabase();
    await client.close();
  });

  const toApi = () => request(api.getHttpServer());
  const toModelService = () => request(modelService.getHttpServer());

  it('stores the learning events through the queue and the worker', async () => {
    const events = [
      viewed(ids.firstMaterial, '2026-02-14T09:00:00Z'),
      viewed(ids.firstMaterial, '2026-02-14T09:05:00Z'),
      viewed(ids.secondMaterial, '2026-02-14T21:30:00+09:00'),
    ];
    await toApi()
      .post('/learning-events')
      .send({ events })
      .expect(202, { accepted: 3 });

    // The worker stores an event before BullMQ marks its job completed, so
    // both are waited for.
    await vi.waitFor(
      async () => {
        expect(await store.collection.countDocuments()).toBe(3);
        const ingestion = await toApi().get('/operator/ingestion').expect(200);
        expect(ingestion.body).toMatchObject({
          queue: { waiting: 0, active: 0, delayed: 0, failed: 0 },
          aggregationRuns: [],
        });
      },
      { timeout: 10_000, interval: 50 },
    );
  });

  it('counts the day in the nightly aggregation', async () => {
    await aggregateDay(
      {
        events: store.collection,
        database: connection.database,
        clock: { now: () => NOW },
      },
      ACTIVITY_DATE,
    );

    const ingestion = await toApi().get('/operator/ingestion').expect(200);
    expect(ingestion.body).toMatchObject({
      aggregationRuns: [
        {
          activityDate: ACTIVITY_DATE,
          status: 'succeeded',
          eventsRead: 3,
          rowsWritten: 2,
          eventsSkipped: 0,
        },
      ],
    });
  });

  it('predicts every enrolled learner with the loaded model', async () => {
    const loaded = await toModelService().get('/operator/model').expect(200);
    expect(loaded.body).toMatchObject({ modelVersion: model.modelVersion });

    await toModelService()
      .post('/prediction-runs')
      .send({ courseRunId: ids.openRun, asOfDate: AS_OF_DATE })
      .expect(200, {
        courseRunId: ids.openRun,
        asOfDate: AS_OF_DATE,
        daysSinceStart: 14,
        modelVersion: model.modelVersion,
        learnerCount: 2,
        newPredictionCount: 2,
      });

    const runs = await toApi().get('/operator/prediction-runs').expect(200);
    expect(runs.body).toEqual({
      predictionRuns: [
        {
          courseRunId: ids.openRun,
          asOfDate: AS_OF_DATE,
          modelVersion: model.modelVersion,
          learnerCount: 2,
          newPredictionCount: 2,
          // PostgreSQL's clock, not the fixed one, records the end of the run.
          finishedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
        },
      ],
    });
  });

  it('lists the learners of that run for the tutor', async () => {
    const response = await toApi()
      .get(`/course-runs/${ids.openRun}/at-risk-learners`)
      .query({ minRiskScore: '0' })
      .expect(200);

    const list = response.body as {
      asOfDate: string;
      modelVersion: string;
      learners: { learnerId: string; riskScore: number }[];
    };
    expect(list.asOfDate).toBe(AS_OF_DATE);
    expect(list.modelVersion).toBe(model.modelVersion);
    // The learner without activity comes first, with the higher risk score.
    expect(list.learners.map((learner) => learner.learnerId)).toEqual([
      ids.submittingLearner,
      ids.activeLearner,
    ]);
  });
});
