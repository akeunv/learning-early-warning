import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DATABASE } from '../database/database.module.js';
import { LEARNING_EVENT_QUEUE } from '../learning-events/learning-event-queue.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  const execute = vi.fn();
  const isPaused = vi.fn();
  let controller: HealthController;

  beforeEach(async () => {
    execute.mockReset().mockResolvedValue({ rows: [] });
    isPaused.mockReset().mockResolvedValue(false);
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: DATABASE, useValue: { execute } },
        {
          provide: LEARNING_EVENT_QUEUE,
          useValue: { waitUntilReady: () => Promise.resolve(), isPaused },
        },
      ],
    }).compile();

    controller = moduleRef.get(HealthController);
  });

  it('reports ok for liveness without asking the database or Redis', () => {
    expect(controller.live()).toEqual({ status: 'ok' });
    expect(execute).not.toHaveBeenCalled();
    expect(isPaused).not.toHaveBeenCalled();
  });

  it('reports ok for readiness when the database and Redis answer', async () => {
    await expect(controller.ready()).resolves.toEqual({ status: 'ok' });
  });

  it('reports unavailable for readiness when the database does not answer', async () => {
    execute.mockRejectedValue(new Error('connect ECONNREFUSED'));
    await expect(controller.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('reports unavailable for readiness when Redis does not answer', async () => {
    isPaused.mockRejectedValue(new Error('Connection is closed.'));
    await expect(controller.ready()).rejects.toThrow(
      'The event queue is not reachable.',
    );
  });
});
