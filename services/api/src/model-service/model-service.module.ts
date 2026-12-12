import { type DynamicModule, Module } from '@nestjs/common';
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

export interface ModelServiceOptions {
  config: ModelServiceConfig;
  /** Loaded and checked before the module starts (ADR 0024). */
  model: RiskModel;
}

/**
 * The model service: prediction runs, health probes, metrics (ADR 0021) and
 * the loaded model's state (ADR 0030). It shares the database module and
 * schema with the API but none of the API's routes.
 */
@Module({})
export class ModelServiceModule {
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
        Clock,
        PredictionMetrics,
        PredictionRunMetricsInterceptor,
        PredictionRunsService,
      ],
      exports: [DATABASE_URL],
    };
  }
}
