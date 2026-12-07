import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app-setup.js';
import { Clock } from '../../src/common/clock.js';
import { APP_CONFIG, type AppConfig } from '../../src/config/app-config.js';

/** Builds the application as main.ts does, against a test database and a fixed clock. */
export async function createTestApp(
  databaseUrl: string,
  now: Date = new Date('2026-03-01T00:00:00Z'),
): Promise<INestApplication<App>> {
  const config: AppConfig = { port: 0, databaseUrl };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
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
