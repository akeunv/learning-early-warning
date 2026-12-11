import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { configureApp } from '../../src/app-setup.js';
import { Clock } from '../../src/common/clock.js';
import { ModelServiceModule } from '../../src/model-service/model-service.module.js';
import type { RiskModel } from '../../src/model-service/risk-model.js';

/**
 * Builds the model service as model-service.ts does, with the model already
 * loaded and the clock fixed at `now`.
 */
export async function createModelServiceTestApp(
  databaseUrl: string,
  model: RiskModel,
  now: Date,
): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ModelServiceModule.register({
        config: {
          port: 0,
          databaseUrl,
          objectStorageDir: '',
          riskModelVersion: model.modelVersion,
        },
        model,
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
