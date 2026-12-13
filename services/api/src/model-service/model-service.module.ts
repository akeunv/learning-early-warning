import {
  type DynamicModule,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Clock } from '../common/clock.js';
import type { ModelServiceConfig } from '../config/app-config.js';
import { DATABASE_URL, DatabaseModule } from '../database/database.module.js';
import { ModelHealthController } from './model-health.controller.js';
import { OperatorModelController } from './operator-model.controller.js';
import { RISK_MODEL } from './model-service.tokens.js';
import {
  MetricsController,
  PredictionMetrics,
  PredictionRunMetricsInterceptor,
} from './prediction-metrics.js';
import { PredictionRunsController } from './prediction-runs.controller.js';
import { PredictionRunsService } from './prediction-runs.service.js';
import type { RiskModel } from './risk-model.js';
import { DEFAULT_QUEUE_PREFIX } from '../learning-events/learning-event-queue.js';
import {
  openWeeklySummaryQueue,
  WEEKLY_SUMMARY_QUEUE,
  type WeeklySummaryQueue,
} from '../weekly-summaries/weekly-summary-job.js';

export interface ModelServiceOptions {
  config: ModelServiceConfig;
  /** Loaded and checked before the module starts (ADR 0024). */
  model: RiskModel;
  /** The Redis key prefix of the weekly summary queue; tests give each file its own. */
  queuePrefix?: string;
}

/**
 * The model service: prediction runs, health probes, metrics (ADR 0021) and
 * the loaded model's state (ADR 0030). It shares the database module and
 * schema with the API but none of the API's routes, and adds a weekly summary
 * job after each run (ADR 0032).
 */
@Module({})
export class ModelServiceModule implements OnApplicationShutdown {
  constructor(
    @Inject(WEEKLY_SUMMARY_QUEUE) private readonly queue: WeeklySummaryQueue,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }

  static register(options: ModelServiceOptions): DynamicModule {
    return {
      module: ModelServiceModule,
      global: true,
      imports: [DatabaseModule],
      controllers: [
        PredictionRunsController,
        ModelHealthController,
        MetricsController,
        OperatorModelController,
      ],
      providers: [
        { provide: DATABASE_URL, useValue: options.config.databaseUrl },
        { provide: RISK_MODEL, useValue: options.model },
        {
          provide: WEEKLY_SUMMARY_QUEUE,
          useFactory: () =>
            openWeeklySummaryQueue(
              options.config.redisUrl,
              options.queuePrefix ?? DEFAULT_QUEUE_PREFIX,
            ),
        },
        Clock,
        PredictionMetrics,
        PredictionRunMetricsInterceptor,
        PredictionRunsService,
      ],
      exports: [DATABASE_URL],
    };
  }
}
