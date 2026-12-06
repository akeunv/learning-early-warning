import { Controller, Get } from '@nestjs/common';

export interface HealthStatus {
  status: 'ok';
}

/**
 * Liveness and readiness probes for the container runtime.
 *
 * Readiness reports the same as liveness until the service depends on
 * PostgreSQL, Redis and MongoDB; then it checks those connections.
 */
@Controller('health')
export class HealthController {
  @Get('live')
  live(): HealthStatus {
    return { status: 'ok' };
  }

  @Get('ready')
  ready(): HealthStatus {
    return { status: 'ok' };
  }
}
