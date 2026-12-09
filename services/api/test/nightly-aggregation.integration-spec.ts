import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { asc, eq } from 'drizzle-orm';
import { type Db, MongoClient } from 'mongodb';
import { inject } from 'vitest';
import {
  type AggregationDependencies,
  aggregateDay,
  NIGHTLY_AGGREGATION_CRON,
  NIGHTLY_AGGREGATION_QUEUE_NAME,
  NIGHTLY_AGGREGATION_SCHEDULER_ID,
  scheduleNightlyAggregation,
} from '../src/aggregation/nightly-aggregation.js';
import {
  createDatabase,
  type DatabaseConnection,
} from '../src/database/database.module.js';
import { aggregationRun, dailyActivity } from '../src/database/schema.js';
import {
  LEARNING_EVENT_COLLECTION,
  LearningEventStore,
  type StoredLearningEvent,
} from '../src/learning-events/learning-event-store.js';
import { ids, insertFixtures } from './support/fixtures.js';
import { testQueuePrefix, testRedisConnection } from './support/test-app.js';
import { createTestDatabase } from './support/test-database.js';

const NOW = new Date('2026-05-01T02:00:00Z');

describe('Nightly aggregation (integration)', () => {
  let client: MongoClient;
  let mongodb: Db;
  let store: LearningEventStore;
  let connection: DatabaseConnection;
  let dependencies: AggregationDependencies;

  beforeAll(async () => {
    connection = createDatabase(await createTestDatabase());
    await insertFixtures(connection.database);
    client = await MongoClient.connect(inject('mongodbUrl'));
    mongodb = client.db(`test_${randomUUID().replaceAll('-', '')}`);
    store = await LearningEventStore.open(mongodb);
    dependencies = {
      events: store.collection,
      database: connection.database,
      clock: { now: () => NOW },
    };
  });

  afterAll(async () => {
    await connection.pool.end();
    await mongodb.dropDatabase();
    await client.close();
  });

  /** Stores one event as the worker would, with the time as the client sent it. */
  async function view(
    occurredAt: string,
    learnerId: string = ids.activeLearner,
    materialId: string = ids.firstMaterial,
  ): Promise<void> {
    await store.insert({
      event: {
        eventId: randomUUID(),
        eventType: 'material_viewed',
        learnerId,
        materialId,
        occurredAt,
        schemaVersion: 1,
      },
      receivedAt: NOW.toISOString(),
    });
  }

  function rowsOf(activityDate: string) {
    return connection.database
      .select({
        learnerId: dailyActivity.learnerId,
        materialId: dailyActivity.materialId,
        clickCount: dailyActivity.clickCount,
      })
      .from(dailyActivity)
      .where(eq(dailyActivity.activityDate, activityDate))
      .orderBy(asc(dailyActivity.learnerId), asc(dailyActivity.materialId));
  }

  function runsOf(activityDate: string) {
    return connection.database
      .select()
      .from(aggregationRun)
      .where(eq(aggregationRun.activityDate, activityDate))
      .orderBy(asc(aggregationRun.startedAt));
  }

  it('counts the events of one UTC day per learner and material', async () => {
    await view('2026-03-01T00:00:00Z');
    await view('2026-03-01T23:59:59.999Z');
    // 08:59 on 2 March in Seoul is 23:59 on 1 March in UTC.
    await view('2026-03-02T08:59:00+09:00');
    await view('2026-03-01T12:00:00Z', ids.activeLearner, ids.secondMaterial);
    await view('2026-03-01T09:00:00+09:00', ids.submittingLearner);
    await view('2026-03-01T10:00:00Z', ids.unknown);
    await view('2026-03-01T11:00:00Z', ids.activeLearner, ids.unknown);
    // Outside the day: 23:59:59 on 28 February and midnight on 2 March, UTC.
    await view('2026-03-01T08:59:59+09:00');
    await view('2026-03-02T00:00:00Z');

    await expect(aggregateDay(dependencies, '2026-03-01')).resolves.toEqual({
      activityDate: '2026-03-01',
      eventsRead: 7,
      rowsWritten: 3,
      eventsSkipped: 2,
    });

    expect(await rowsOf('2026-03-01')).toEqual([
      {
        learnerId: ids.activeLearner,
        materialId: ids.firstMaterial,
        clickCount: 3,
      },
      {
        learnerId: ids.activeLearner,
        materialId: ids.secondMaterial,
        clickCount: 1,
      },
      {
        learnerId: ids.submittingLearner,
        materialId: ids.firstMaterial,
        clickCount: 1,
      },
    ]);
    expect(await runsOf('2026-03-01')).toEqual([
      {
        id: expect.any(String),
        activityDate: '2026-03-01',
        status: 'succeeded',
        startedAt: NOW,
        finishedAt: NOW,
        eventsRead: 7,
        rowsWritten: 3,
        eventsSkipped: 2,
      },
    ]);
  });

  it('gives the same rows when it runs twice and records both runs', async () => {
    await view('2026-03-10T10:00:00Z');
    await view('2026-03-10T11:00:00Z');

    const first = await aggregateDay(dependencies, '2026-03-10');
    const rows = await rowsOf('2026-03-10');
    const second = await aggregateDay(dependencies, '2026-03-10');

    expect(second).toEqual(first);
    expect(await rowsOf('2026-03-10')).toEqual(rows);
    expect(rows).toEqual([
      {
        learnerId: ids.activeLearner,
        materialId: ids.firstMaterial,
        clickCount: 2,
      },
    ]);
    expect((await runsOf('2026-03-10')).map((run) => run.status)).toEqual([
      'succeeded',
      'succeeded',
    ]);
  });

  it('counts a late event when the day runs again', async () => {
    await view('2026-03-11T10:00:00Z');
    await aggregateDay(dependencies, '2026-03-11');

    await view('2026-03-11T20:00:00Z');
    await view('2026-03-11T21:00:00Z', ids.activeLearner, ids.secondMaterial);
    await expect(aggregateDay(dependencies, '2026-03-11')).resolves.toEqual({
      activityDate: '2026-03-11',
      eventsRead: 3,
      rowsWritten: 2,
      eventsSkipped: 0,
    });
    expect(await rowsOf('2026-03-11')).toEqual([
      {
        learnerId: ids.activeLearner,
        materialId: ids.firstMaterial,
        clickCount: 2,
      },
      {
        learnerId: ids.activeLearner,
        materialId: ids.secondMaterial,
        clickCount: 1,
      },
    ]);
  });

  it('leaves the rows of other days alone', async () => {
    await view('2026-03-20T10:00:00Z');
    await view('2026-03-21T10:00:00Z');
    await aggregateDay(dependencies, '2026-03-20');
    await aggregateDay(dependencies, '2026-03-21');

    await aggregateDay(dependencies, '2026-03-21');
    expect(await rowsOf('2026-03-20')).toHaveLength(1);
  });

  it('writes no rows and records the run for a day without events', async () => {
    await expect(aggregateDay(dependencies, '2026-03-30')).resolves.toEqual({
      activityDate: '2026-03-30',
      eventsRead: 0,
      rowsWritten: 0,
      eventsSkipped: 0,
    });
    expect(await runsOf('2026-03-30')).toHaveLength(1);
  });

  it('keeps the earlier rows and records a failed run when MongoDB fails', async () => {
    await view('2026-04-01T10:00:00Z');
    await aggregateDay(dependencies, '2026-04-01');
    const rows = await rowsOf('2026-04-01');

    const unreachable = new MongoClient('mongodb://127.0.0.1:1', {
      serverSelectionTimeoutMS: 500,
    });
    try {
      await expect(
        aggregateDay(
          {
            ...dependencies,
            events: unreachable
              .db('unreachable')
              .collection<StoredLearningEvent>(LEARNING_EVENT_COLLECTION),
          },
          '2026-04-01',
        ),
      ).rejects.toThrow();
    } finally {
      await unreachable.close();
    }

    expect(await rowsOf('2026-04-01')).toEqual(rows);
    const runs = await runsOf('2026-04-01');
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({
      status: 'failed',
      eventsRead: null,
      rowsWritten: null,
      eventsSkipped: null,
    });
  });

  it('schedules one nightly run at 02:00 UTC', async () => {
    const queue = new Queue(NIGHTLY_AGGREGATION_QUEUE_NAME, {
      connection: testRedisConnection(),
      prefix: testQueuePrefix(),
    });
    try {
      await scheduleNightlyAggregation(queue);
      const [pending] = await queue.getDelayed();
      // Every worker schedules at start. Upserting again would replace the
      // pending run, which drops a run that is overdue while no worker runs.
      const upsert = vi.spyOn(queue, 'upsertJobScheduler');
      await scheduleNightlyAggregation(queue);

      expect(upsert).not.toHaveBeenCalled();
      expect((await queue.getDelayed()).map((job) => job.id)).toEqual([
        pending?.id,
      ]);
      expect(await queue.getJobSchedulersCount()).toBe(1);
      expect(
        await queue.getJobScheduler(NIGHTLY_AGGREGATION_SCHEDULER_ID),
      ).toMatchObject({ pattern: NIGHTLY_AGGREGATION_CRON, tz: 'UTC' });
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});
