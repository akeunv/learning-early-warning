import {
  type CallHandler,
  Controller,
  type ExecutionContext,
  Get,
  Header,
  HttpException,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import {
  collectDefaultMetrics,
  Counter,
  Histogram,
  Registry,
} from 'prom-client';
import { type Observable, tap } from 'rxjs';
import { RISK_MODEL } from './model-service.tokens.js';
import type { RiskModel } from './risk-model.js';

/** succeeded: 200. rejected: a client error below 500, such as 400, 404, 409 or 422. failed: any other error (ADR 0025). */
export type PredictionRunOutcome = 'succeeded' | 'rejected' | 'failed';

/**
 * The metrics of the model service in one registry of its own (ADR 0025). The
 * labels hold only the model version and the outcome, never a learner.
 */
@Injectable()
export class PredictionMetrics {
  readonly registry = new Registry();
  private readonly modelVersion: string;
  private readonly runDuration: Histogram<'model_version' | 'outcome'>;
  private readonly runs: Counter<'model_version' | 'outcome'>;
  private readonly predictions: Counter<'model_version'>;

  constructor(@Inject(RISK_MODEL) model: RiskModel) {
    this.modelVersion = model.modelVersion;
    this.runDuration = new Histogram({
      name: 'risk_prediction_run_duration_seconds',
      help: 'Time that each prediction run took, by model version and outcome.',
      labelNames: ['model_version', 'outcome'],
      registers: [this.registry],
    });
    this.runs = new Counter({
      name: 'risk_prediction_runs_total',
      help: 'Prediction runs by model version and outcome.',
      labelNames: ['model_version', 'outcome'],
      registers: [this.registry],
    });
    this.predictions = new Counter({
      name: 'risk_predictions_total',
      help: 'Predictions that prediction runs added to the risk_prediction table.',
      labelNames: ['model_version'],
      registers: [this.registry],
    });
    collectDefaultMetrics({ register: this.registry });
  }

  countRun(outcome: PredictionRunOutcome, seconds: number): void {
    const labels = { model_version: this.modelVersion, outcome };
    this.runs.inc(labels);
    this.runDuration.observe(labels, seconds);
  }

  countPredictions(count: number): void {
    this.predictions.inc({ model_version: this.modelVersion }, count);
  }
}

/**
 * Times each prediction run and counts its outcome. It wraps the validation
 * pipe as well, so a rejected request body counts as a rejected run.
 */
@Injectable()
export class PredictionRunMetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: PredictionMetrics) {}

  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    const started = process.hrtime.bigint();
    const seconds = () => Number(process.hrtime.bigint() - started) / 1e9;
    return next.handle().pipe(
      tap({
        next: () => {
          this.metrics.countRun('succeeded', seconds());
        },
        error: (error: unknown) => {
          this.metrics.countRun(outcomeOf(error), seconds());
        },
      }),
    );
  }
}

function outcomeOf(error: unknown): PredictionRunOutcome {
  return error instanceof HttpException && error.getStatus() < 500
    ? 'rejected'
    : 'failed';
}

@Controller('metrics')
export class MetricsController {
  constructor(private readonly metrics: PredictionMetrics) {}

  /** The Prometheus text format. */
  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async read(): Promise<string> {
    return this.metrics.registry.metrics();
  }
}
