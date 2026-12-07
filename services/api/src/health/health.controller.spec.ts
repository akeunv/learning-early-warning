import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DATABASE } from '../database/database.module.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  const execute = vi.fn();
  let controller: HealthController;

  beforeEach(async () => {
    execute.mockReset();
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: DATABASE, useValue: { execute } }],
    }).compile();

    controller = moduleRef.get(HealthController);
  });

  it('reports ok for liveness without asking the database', () => {
    expect(controller.live()).toEqual({ status: 'ok' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('reports ok for readiness when the database answers', async () => {
    execute.mockResolvedValue({ rows: [] });
    await expect(controller.ready()).resolves.toEqual({ status: 'ok' });
  });

  it('reports unavailable for readiness when the database does not answer', async () => {
    execute.mockRejectedValue(new Error('connect ECONNREFUSED'));
    await expect(controller.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
