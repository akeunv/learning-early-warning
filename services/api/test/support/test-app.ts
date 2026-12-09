import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { inject } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app-setup.js';
import { Clock } from '../../src/common/clock.js';
import { APP_CONFIG, type AppConfig } from '../../src/config/app-config.js';
import { QUEUE_PREFIX } from '../../src/learning-events/learning-event-queue.js';

export interface TestAppOptions {
  /** What the clock answers; 2026-03-01 by default. */
  now?: Date;
  /** The project's Redis server by default. */
  redisUrl?: string;
  /** A new prefix by default, so that test files do not share queues. */
  queuePrefix?: string;
}

/** Builds the application as main.ts does, against a test database and a fixed clock. */
export async function createTestApp(
  databaseUrl: string,
  options: TestAppOptions = {},
): Promise<INestApplication<App>> {
  const now = options.now ?? new Date('2026-03-01T00:00:00Z');
  const config: AppConfig = {
    port: 0,
    databaseUrl,
    redisUrl: options.redisUrl ?? inject('redisUrl'),
  };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(Clock)
    .useValue({ now: () => now })
    .overrideProvider(QUEUE_PREFIX)
    .useValue(options.queuePrefix ?? testQueuePrefix())
    .compile();

  // Nest declares its option types as classes; an object literal is the documented use.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = moduleRef.createNestApplication<INestApplication<App>>({
    logger: false,
  });
  configureApp(app);
  await app.init();
  return app;
}

/** A Redis key prefix that no other test uses. */
export function testQueuePrefix(): string {
  return `test-${randomUUID()}`;
}

/** BullMQ connection options for the project's Redis server. */
export function testRedisConnection(): { host: string; port: number } {
  const url = new URL(inject('redisUrl'));
  return { host: url.hostname, port: Number(url.port) };
}
