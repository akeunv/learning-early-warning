import { randomUUID } from 'node:crypto';
import { UnrecoverableError, type Worker } from 'bullmq';
import { type Db, MongoClient } from 'mongodb';
import { inject } from 'vitest';
import type {
  LearningEvent,
  LearningEventJobData,
} from '../src/learning-events/learning-event.js';
import {
  enqueueLearningEvents,
  type LearningEventQueue,
  openLearningEventQueue,
  type RetryPolicy,
  retryFailedLearningEvents,
} from '../src/learning-events/learning-event-queue.js';
import {
  type LearningEventSink,
  LearningEventStore,
  type StoreResult,
} from '../src/learning-events/learning-event-store.js';
import {
  processLearningEventJob,
  startLearningEventWorker,
} from '../src/learning-events/learning-event-worker.js';
import { ids } from './support/fixtures.js';
import { testQueuePrefix } from './support/test-app.js';

const RECEIVED_AT = new Date('2026-03-01T09:30:05.000Z');
/** Short delays keep the retry tests fast; the policy itself is under test elsewhere. */
const FAST_RETRIES: RetryPolicy = { attempts: 3, backoffDelayMs: 10 };

function newEvent(overrides: Partial<LearningEvent> = {}): LearningEvent {
  return {
    eventId: randomUUID(),
    eventType: 'material_viewed',
    learnerId: ids.activeLearner,
    materialId: ids.firstMaterial,
    occurredAt: '2026-03-01T18:30:00.250+09:00',
    schemaVersion: 1,
    ...overrides,
  };
}

/** Fails the given number of times, as an unreachable MongoDB would, then stores. */
class FlakySink implements LearningEventSink {
  calls = 0;

  constructor(
    private readonly store: LearningEventSink,
    private failuresLeft: number,
  ) {}

  async insert(data: LearningEventJobData): Promise<StoreResult> {
    this.calls += 1;
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw new Error('MongoDB is not reachable.');
    }
    return this.store.insert(data);
  }

  heal(): void {
    this.failuresLeft = 0;
  }
}

describe('Learning event worker (integration)', () => {
  let client: MongoClient;
  let mongodb: Db;
  let store: LearningEventStore;
  let queue: LearningEventQueue;
  let worker: Worker | undefined;

  beforeAll(async () => {
    client = await MongoClient.connect(inject('mongodbUrl'));
    mongodb = client.db(`test_${randomUUID().replaceAll('-', '')}`);
    store = await LearningEventStore.open(mongodb);
  });

  afterAll(async () => {
    await mongodb.dropDatabase();
    await client.close();
  });

  beforeEach(() => {
    queue = openLearningEventQueue(inject('redisUrl'), testQueuePrefix());
  });

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
    await queue.obliterate({ force: true });
    await queue.close();
  });

  function startWorker(sink: LearningEventSink): void {
    worker = startLearningEventWorker({
      redisUrl: inject('redisUrl'),
      sink,
      prefix: queue.opts.prefix,
    });
  }

  async function waitForState(
    jobId: string,
    state: 'completed' | 'failed',
  ): Promise<void> {
    await vi.waitFor(
      async () => {
        expect(await queue.getJobState(jobId)).toBe(state);
      },
      { timeout: 10_000, interval: 50 },
    );
  }

  it('stores the event with its times as dates', async () => {
    const event = newEvent();
    startWorker(store);

    await expect(
      enqueueLearningEvents(queue, [event], RECEIVED_AT, FAST_RETRIES),
    ).resolves.toBe(1);
    await waitForState(event.eventId, 'completed');

    expect(await store.collection.findOne({ _id: event.eventId })).toEqual({
      _id: event.eventId,
      eventType: 'material_viewed',
      learnerId: ids.activeLearner,
      materialId: ids.firstMaterial,
      occurredAt: new Date('2026-03-01T09:30:00.250Z'),
      schemaVersion: 1,
      receivedAt: RECEIVED_AT,
    });
  });

  it('indexes the events by occurredAt', async () => {
    const indexes = await store.collection.indexes();
    expect(indexes.map((index) => index.key)).toContainEqual({ occurredAt: 1 });
  });

  it('keeps one document when the same event arrives twice', async () => {
    const data = { event: newEvent(), receivedAt: RECEIVED_AT.toISOString() };

    await expect(processLearningEventJob(data, store)).resolves.toBe(
      'inserted',
    );
    await expect(processLearningEventJob(data, store)).resolves.toBe(
      'duplicate',
    );
    expect(
      await store.collection.countDocuments({ _id: data.event.eventId }),
    ).toBe(1);
  });

  it('stores the event after failed attempts', async () => {
    const event = newEvent();
    const sink = new FlakySink(store, 2);
    startWorker(sink);

    await enqueueLearningEvents(queue, [event], RECEIVED_AT, FAST_RETRIES);
    await waitForState(event.eventId, 'completed');

    expect(sink.calls).toBe(3);
    expect(await store.collection.countDocuments({ _id: event.eventId })).toBe(
      1,
    );
  });

  it('marks the job failed when every attempt fails', async () => {
    const event = newEvent();
    const sink = new FlakySink(store, Number.POSITIVE_INFINITY);
    startWorker(sink);

    await enqueueLearningEvents(queue, [event], RECEIVED_AT, FAST_RETRIES);
    await waitForState(event.eventId, 'failed');

    const job = await queue.getJob(event.eventId);
    expect(job?.attemptsMade).toBe(3);
    expect(job?.failedReason).toBe('MongoDB is not reachable.');
    expect(await store.collection.countDocuments({ _id: event.eventId })).toBe(
      0,
    );
  });

  it('fails a job that breaks the contract without trying again', async () => {
    const data = {
      event: { ...newEvent(), occurredAt: 'yesterday' },
      receivedAt: RECEIVED_AT.toISOString(),
    };
    await expect(processLearningEventJob(data, store)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );

    const sink = new FlakySink(store, 0);
    startWorker(sink);
    // Only a job written to Redis by something other than the API can look like this.
    await queue.add('material_viewed', data, {
      jobId: data.event.eventId,
      attempts: 5,
    });
    await waitForState(data.event.eventId, 'failed');

    expect((await queue.getJob(data.event.eventId))?.attemptsMade).toBe(1);
    expect(sink.calls).toBe(0);
  });

  it('stores failed events after an operator retries them', async () => {
    const events = [newEvent(), newEvent()];
    const sink = new FlakySink(store, Number.POSITIVE_INFINITY);
    startWorker(sink);

    await enqueueLearningEvents(queue, events, RECEIVED_AT, {
      attempts: 1,
      backoffDelayMs: 10,
    });
    for (const event of events) {
      await waitForState(event.eventId, 'failed');
    }

    sink.heal();
    await expect(retryFailedLearningEvents(queue)).resolves.toBe(2);
    for (const event of events) {
      await waitForState(event.eventId, 'completed');
    }
    expect(
      await store.collection.countDocuments({
        _id: { $in: events.map((event) => event.eventId) },
      }),
    ).toBe(2);
  });
  it('gives a retried event the full attempts again', async () => {
    const event = newEvent();
    // Two attempts fail, then the first attempt after the retry fails too.
    const sink = new FlakySink(store, 3);
    startWorker(sink);

    await enqueueLearningEvents(queue, [event], RECEIVED_AT, {
      attempts: 2,
      backoffDelayMs: 10,
    });
    await waitForState(event.eventId, 'failed');

    await expect(retryFailedLearningEvents(queue)).resolves.toBe(1);
    await waitForState(event.eventId, 'completed');
    expect(sink.calls).toBe(4);
  });

  it('stores an event at a leap second in its minute', async () => {
    const data = {
      event: newEvent({ occurredAt: '2026-03-01T23:59:60Z' }),
      receivedAt: RECEIVED_AT.toISOString(),
    };
    await processLearningEventJob(data, store);
    expect(
      (await store.collection.findOne({ _id: data.event.eventId }))?.occurredAt,
    ).toEqual(new Date('2026-03-01T23:59:59.999Z'));
  });
});
