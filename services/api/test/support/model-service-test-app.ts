import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { inject } from 'vitest';
import { configureApp } from '../../src/app-setup.js';
import { Clock } from '../../src/common/clock.js';
import { ModelServiceModule } from '../../src/model-service/model-service.module.js';
import type { RiskModel } from '../../src/model-service/risk-model.js';
import { testQueuePrefix } from './test-app.js';

export interface ModelServiceTestAppOptions {
  /** The project's Redis server by default. */
  redisUrl?: string;
  /** A new prefix by default, so that test files do not share queues. */
  queuePrefix?: string;
}

/**
 * Builds the model service as model-service.ts does, with the model already
 * loaded and the clock fixed at `now`.
 */
export async function createModelServiceTestApp(
  databaseUrl: string,
  model: RiskModel,
  now: Date,
  options: ModelServiceTestAppOptions = {},
): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ModelServiceModule.register({
        config: {
          port: 0,
          databaseUrl,
          redisUrl: options.redisUrl ?? inject('redisUrl'),
          objectStorageDir: '',
          riskModelVersion: model.modelVersion,
        },
        model,
        queuePrefix: options.queuePrefix ?? testQueuePrefix(),
      }),
    ],
  })
    .overrideProvider(Clock)
    .useValue({ now: () => now })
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
