import {
  Controller,
  Get,
  Inject,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DATABASE, type Database } from '../database/database.module.js';
import type { HealthStatus } from '../health/health.controller.js';

/**
 * Liveness and readiness probes of the model service (ADR 0024). The service
 * listens only after the model has loaded, so readiness checks PostgreSQL
 * alone.
 */
@Controller('health')
export class ModelHealthController {
  private readonly logger = new Logger(ModelHealthController.name);

  constructor(@Inject(DATABASE) private readonly database: Database) {}

  @Get('live')
  live(): HealthStatus {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(): Promise<HealthStatus> {
    try {
      await this.database.execute(sql`select 1`);
    } catch (error) {
      this.logger.warn(
        `Readiness check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException('The database is not reachable.');
    }
    return { status: 'ok' };
  }
}
