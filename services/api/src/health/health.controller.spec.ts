import { Test } from '@nestjs/testing';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  let controller: HealthController;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
    }).compile();

    controller = moduleRef.get(HealthController);
  });

  it('reports ok for liveness', () => {
    expect(controller.live()).toEqual({ status: 'ok' });
  });

  it('reports ok for readiness', () => {
    expect(controller.ready()).toEqual({ status: 'ok' });
  });
});
