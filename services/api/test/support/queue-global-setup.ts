import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import type { TestProject } from 'vitest/node';

// Keep in step with the redis and mongodb services in docker-compose.yml.
const REDIS_IMAGE = 'redis:8.12.2-trixie';
const MONGODB_IMAGE = 'mongo:9.0.8-resolute';

let redis: StartedRedisContainer | undefined;
let mongodb: StartedMongoDBContainer | undefined;

/**
 * Starts one Redis and one MongoDB server for a test project. Test files keep
 * apart by queue prefix (Redis) and database name (MongoDB).
 */
export async function setup(project: TestProject): Promise<void> {
  [redis, mongodb] = await Promise.all([
    new RedisContainer(REDIS_IMAGE).start(),
    new MongoDBContainer(MONGODB_IMAGE).start(),
  ]);
  project.provide('redisUrl', redis.getConnectionUrl());
  project.provide(
    'mongodbUrl',
    `${mongodb.getConnectionString()}?directConnection=true`,
  );
}

export async function teardown(): Promise<void> {
  await Promise.all([redis?.stop(), mongodb?.stop()]);
}

declare module 'vitest' {
  export interface ProvidedContext {
    redisUrl: string;
    mongodbUrl: string;
  }
}
