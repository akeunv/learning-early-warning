import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';

describe('Health endpoints (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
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

  it('GET an unknown path returns 404', async () => {
    await request(app.getHttpServer()).get('/unknown').expect(404);
  });
});
