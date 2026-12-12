import { Inject, Injectable } from '@nestjs/common';
import { desc } from 'drizzle-orm';
import { DATABASE, type Database } from '../database/database.module.js';
import { aggregationRun, predictionRun } from '../database/schema.js';
import {
  countLearningEventJobs,
  LEARNING_EVENT_QUEUE,
  type LearningEventJobCounts,
  type LearningEventQueue,
} from '../learning-events/learning-event-queue.js';

/** Nightly aggregation runs in the ingestion state: one week. */
const AGGREGATION_RUN_COUNT = 7;

export interface AggregationRunState {
  activityDate: string;
  status: 'succeeded' | 'failed';
  startedAt: Date;
  finishedAt: Date;
  /** null for a failed run. */
  eventsRead: number | null;
  rowsWritten: number | null;
  eventsSkipped: number | null;
}

export interface IngestionState {
  queue: LearningEventJobCounts;
  /** Latest first. */
  aggregationRuns: AggregationRunState[];
}

export interface PredictionRunState {
  courseRunId: string;
  asOfDate: string;
  modelVersion: string;
  learnerCount: number;
  newPredictionCount: number;
  finishedAt: Date;
}

export interface PredictionRunList {
  /** Latest first. */
  predictionRuns: PredictionRunState[];
}

/** Read-only state of the API's side of the service (ADR 0030). */
@Injectable()
export class OperatorService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(LEARNING_EVENT_QUEUE) private readonly queue: LearningEventQueue,
  ) {}

  /** Throws QueueUnavailableError while Redis is unreachable. */
  async ingestion(): Promise<IngestionState> {
    const queue = await countLearningEventJobs(this.queue);
    const aggregationRuns = await this.database
      .select({
        activityDate: aggregationRun.activityDate,
        status: aggregationRun.status,
        startedAt: aggregationRun.startedAt,
        finishedAt: aggregationRun.finishedAt,
        eventsRead: aggregationRun.eventsRead,
        rowsWritten: aggregationRun.rowsWritten,
        eventsSkipped: aggregationRun.eventsSkipped,
      })
      .from(aggregationRun)
      .orderBy(desc(aggregationRun.startedAt), desc(aggregationRun.id))
      .limit(AGGREGATION_RUN_COUNT);
    return { queue, aggregationRuns };
  }

  async predictionRuns(limit: number): Promise<PredictionRunList> {
    const predictionRuns = await this.database
      .select({
        courseRunId: predictionRun.courseRunId,
        asOfDate: predictionRun.asOfDate,
        modelVersion: predictionRun.modelVersion,
        learnerCount: predictionRun.learnerCount,
        newPredictionCount: predictionRun.newPredictionCount,
        finishedAt: predictionRun.finishedAt,
      })
      .from(predictionRun)
      .orderBy(desc(predictionRun.finishedAt), desc(predictionRun.id))
      .limit(limit);
    return { predictionRuns };
  }
}
