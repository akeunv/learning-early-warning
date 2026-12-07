import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp } from './support/test-app.js';
import { createTestDatabase } from './support/test-database.js';

describe('Health endpoints (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createTestApp(await createTestDatabase());
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(['/health/live', '/health/ready'])(
    'GET %s returns 200 with status ok',
    async (path) => {
      await request(app.getHttpServer())
        .get(path)
        .expect(200)
        .expect('Content-Type', /application\/json/)
        .expect({ status: 'ok' });
    },
  );

  it('GET an unknown path returns 404 as problem details', async () => {
    const response = await request(app.getHttpServer())
      .get('/unknown')
      .expect(404)
      .expect('Content-Type', /application\/problem\+json/);
    expect(response.body).toMatchObject({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      instance: '/unknown',
    });
  });
});
