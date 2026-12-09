import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type {
  LearningEvent,
  LearningEventJobData,
} from '../src/learning-events/learning-event.js';
import { LEARNING_EVENT_QUEUE_NAME } from '../src/learning-events/learning-event.js';
import { ids } from './support/fixtures.js';
import {
  createTestApp,
  testQueuePrefix,
  testRedisConnection,
} from './support/test-app.js';
import { createTestDatabase } from './support/test-database.js';

const PROBLEM_JSON = /application\/problem\+json/;
const NOW = new Date('2026-03-01T09:30:05Z');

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

describe('Learning event API (e2e)', () => {
  let app: INestApplication<App>;
  let queue: Queue<LearningEventJobData>;

  beforeAll(async () => {
    const queuePrefix = testQueuePrefix();
    app = await createTestApp(await createTestDatabase(), {
      now: NOW,
      queuePrefix,
    });
    // No worker runs in this file, so accepted jobs stay waiting.
    queue = new Queue(LEARNING_EVENT_QUEUE_NAME, {
      connection: testRedisConnection(),
      prefix: queuePrefix,
    });
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('returns 202 and puts one job per event on the queue', async () => {
    const events = [
      newEvent(),
      newEvent({ occurredAt: '2026-03-01T09:30:00Z' }),
    ];

    await http()
      .post('/learning-events')
      .send({ events })
      .expect(202)
      .expect('Content-Type', /application\/json/)
      .expect({ accepted: 2 });

    for (const event of events) {
      const job = await queue.getJob(event.eventId);
      expect(job?.data).toEqual({ event, receivedAt: NOW.toISOString() });
      expect(job?.opts).toMatchObject({
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 24 * 60 * 60 },
      });
      expect(job?.opts.removeOnFail).toBeFalsy();
    }
  });

  it('adds an event once when it arrives twice', async () => {
    const event = newEvent();
    const before = await queue.getWaitingCount();

    for (let i = 0; i < 2; i += 1) {
      await http()
        .post('/learning-events')
        .send({ events: [event] })
        .expect(202)
        .expect({ accepted: 1 });
    }
    expect(await queue.getWaitingCount()).toBe(before + 1);
  });

  it('returns 400 naming the field of the event that is not valid', async () => {
    const valid = newEvent();
    const response = await http()
      .post('/learning-events')
      .send({ events: [valid, newEvent({ occurredAt: 'yesterday' })] })
      .expect(400)
      .expect('Content-Type', PROBLEM_JSON);
    expect(response.body).toMatchObject({
      status: 400,
      detail: 'The request is not valid.',
      errors: [expect.objectContaining({ field: 'events.1.occurredAt' })],
    });
    // A request is taken whole or not at all.
    expect(await queue.getJob(valid.eventId)).toBeUndefined();
  });

  it('returns 400 for more than 100 events', async () => {
    const events = Array.from({ length: 101 }, () => newEvent());
    const response = await http()
      .post('/learning-events')
      .send({ events })
      .expect(400)
      .expect('Content-Type', PROBLEM_JSON);
    expect(response.body).toMatchObject({
      errors: [expect.objectContaining({ field: 'events' })],
    });
  });

  it('reports ready while PostgreSQL and Redis respond', async () => {
    await http().get('/health/ready').expect(200).expect({ status: 'ok' });
  });
});

describe('Learning event API without Redis (e2e)', () => {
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

  it('returns 503 instead of accepting events', async () => {
    const response = await request(app.getHttpServer())
      .post('/learning-events')
      .send({ events: [newEvent()] })
      .expect(503)
      .expect('Content-Type', PROBLEM_JSON);
    expect(response.body).toMatchObject({ status: 503 });
  });

  it('reports not ready', async () => {
    await request(app.getHttpServer())
      .get('/health/ready')
      .expect(503)
      .expect('Content-Type', PROBLEM_JSON);
  });

  it('still reports live', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });
});
