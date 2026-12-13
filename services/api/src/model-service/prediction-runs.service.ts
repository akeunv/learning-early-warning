import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { Clock } from '../common/clock.js';
import { DATABASE, type Database } from '../database/database.module.js';
import { aggregationRun, courseRun } from '../database/schema.js';
import {
  enqueueWeeklySummary,
  WEEKLY_SUMMARY_QUEUE,
  type WeeklySummaryQueue,
} from '../weekly-summaries/weekly-summary-job.js';
import { RISK_MODEL } from './model-service.tokens.js';
import { PredictionMetrics } from './prediction-metrics.js';
import {
  type FeatureValues,
  type RiskModel,
  riskReasons,
  riskScore,
} from './risk-model.js';

/** The days of a course run on which the model was evaluated (ADR 0019, ADR 0022). */
const FIRST_PREDICTION_DAY = 7;
const LAST_PREDICTION_DAY = 70;

const MILLISECONDS_PER_DAY = 86_400_000;

export interface PredictionRunResult {
  courseRunId: string;
  asOfDate: string;
  daysSinceStart: number;
  modelVersion: string;
  learnerCount: number;
  newPredictionCount: number;
}

interface LearnerFeatures {
  enrollmentId: string;
  learnerId: string;
  features: FeatureValues;
}

interface FeatureRow {
  enrollment_id: string;
  learner_id: string;
  click_count_total: string;
  active_day_count: string;
  click_count_last_7_days: string;
  days_since_last_activity: string;
}

// The features of ADR 0019 for every learner enrolled on the cutoff date, from
// the activity before that date. A learner counts when the registration date
// is on or before the cutoff date and no unregistration date is before it, the
// same rule as the training examples. Days before the start of the run count
// as day 0. Parameters: $1 course run, $2 cutoff date, $3 start date, $4 day
// number of the cutoff date.
const FEATURE_QUERY = `
with chosen as (
  select id as enrollment_id, learner_id
  from enrollment
  where course_run_id = $1
    and (registered_at at time zone 'UTC')::date <= $2::date
    and (unregistered_at is null
         or (unregistered_at at time zone 'UTC')::date >= $2::date)
),
daily as (
  select activity.learner_id,
         greatest(activity.activity_date - $3::date, 0) as day,
         sum(activity.click_count) as clicks
  from daily_activity activity
  join material on material.id = activity.material_id
  where material.course_run_id = $1
    and activity.activity_date < $2::date
    and activity.learner_id in (select learner_id from chosen)
  group by activity.learner_id, day
  having sum(activity.click_count) > 0
)
select chosen.enrollment_id,
       chosen.learner_id,
       coalesce(sum(daily.clicks), 0) as click_count_total,
       count(daily.day) as active_day_count,
       coalesce(sum(daily.clicks) filter (where daily.day >= $4::int - 7), 0)
         as click_count_last_7_days,
       $4::int - coalesce(max(daily.day), 0) as days_since_last_activity
from chosen
left join daily on daily.learner_id = chosen.learner_id
group by chosen.enrollment_id, chosen.learner_id
order by chosen.enrollment_id`;

// One statement writes every prediction of the run, whatever the number of
// learners: the values travel as arrays. A learner that already has a
// prediction for the cutoff date and model version keeps it.
const INSERT_QUERY = `
insert into risk_prediction (enrollment_id, learner_id, course_run_id, as_of_date,
  model_version, risk_score, features, risk_reasons)
select enrollment_id, learner_id, $1, $2::date, $3, risk_score, features, risk_reasons
from unnest($4::uuid[], $5::uuid[], $6::float8[], $7::jsonb[], $8::jsonb[])
  as prediction(enrollment_id, learner_id, risk_score, features, risk_reasons)
on conflict (enrollment_id, as_of_date, model_version) do nothing`;

// The run record, in the same transaction as the predictions. finished_at is
// the time of the statement, not of the start of the transaction.
const RUN_QUERY = `
insert into prediction_run (course_run_id, as_of_date, model_version, learner_count,
  new_prediction_count, started_at, finished_at)
values ($1, $2::date, $3, $4, $5, $6, clock_timestamp())
returning id`;

const logger = new Logger('PredictionRuns');

/** Runs a prediction for one course run and cutoff date (ADR 0022, ADR 0023). */
@Injectable()
export class PredictionRunsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(RISK_MODEL) private readonly model: RiskModel,
    private readonly metrics: PredictionMetrics,
    private readonly clock: Clock,
    @Inject(WEEKLY_SUMMARY_QUEUE)
    private readonly summaryQueue: WeeklySummaryQueue,
  ) {}

  async run(
    courseRunId: string,
    asOfDate: string,
  ): Promise<PredictionRunResult> {
    const startedAt = this.clock.now();
    const { startDate, daysSinceStart } = await this.dayOf(
      courseRunId,
      asOfDate,
    );
    await this.checkActivityComplete(asOfDate, startedAt);
    const learners = await this.featuresOf(
      courseRunId,
      asOfDate,
      startDate,
      daysSinceStart,
    );
    const { runId, newPredictionCount } = await this.record(
      courseRunId,
      asOfDate,
      learners,
      startedAt,
    );
    this.metrics.countPredictions(newPredictionCount);
    await this.addSummaryJob(runId);
    return {
      courseRunId,
      asOfDate,
      daysSinceStart,
      modelVersion: this.model.modelVersion,
      learnerCount: learners.length,
      newPredictionCount,
    };
  }

  /**
   * Adds the weekly summary job of the run (ADR 0032). The run is already
   * recorded, so a queue that does not answer leaves it successful; an
   * operator adds the job again with cli/summarize.js.
   */
  private async addSummaryJob(runId: string): Promise<void> {
    try {
      await enqueueWeeklySummary(this.summaryQueue, runId);
    } catch (error) {
      logger.warn(
        `The weekly summary job of prediction run ${runId} was not queued: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** The cutoff date as a day of the course run, which must be day 7 to day 70. */
  private async dayOf(
    courseRunId: string,
    asOfDate: string,
  ): Promise<{ startDate: string; daysSinceStart: number }> {
    const [run] = await this.database
      .select({ startDate: courseRun.startDate })
      .from(courseRun)
      .where(eq(courseRun.id, courseRunId));
    if (run === undefined) {
      throw new NotFoundException(`Course run ${courseRunId} does not exist.`);
    }
    const day =
      (Date.parse(`${asOfDate}T00:00:00Z`) -
        Date.parse(`${run.startDate}T00:00:00Z`)) /
      MILLISECONDS_PER_DAY;
    if (day < FIRST_PREDICTION_DAY || day > LAST_PREDICTION_DAY) {
      throw new UnprocessableEntityException(
        `The cutoff date ${asOfDate} is day ${String(day)} of the course run; predictions cover day ${String(FIRST_PREDICTION_DAY)} to day ${String(LAST_PREDICTION_DAY)}.`,
      );
    }
    return { startDate: run.startDate, daysSinceStart: day };
  }

  /**
   * The activity before the cutoff date must be complete (ADR 0022): the date
   * is not after today, and the nightly aggregation of the day before has
   * succeeded. A run with incomplete activity would record predictions that
   * no later run replaces.
   */
  private async checkActivityComplete(
    asOfDate: string,
    now: Date,
  ): Promise<void> {
    const today = now.toISOString().slice(0, 10);
    if (asOfDate > today) {
      throw new UnprocessableEntityException(
        `The cutoff date ${asOfDate} is after today, ${today} (UTC).`,
      );
    }
    const previousDay = new Date(
      Date.parse(`${asOfDate}T00:00:00Z`) - MILLISECONDS_PER_DAY,
    )
      .toISOString()
      .slice(0, 10);
    const [succeeded] = await this.database
      .select({ id: aggregationRun.id })
      .from(aggregationRun)
      .where(
        and(
          eq(aggregationRun.activityDate, previousDay),
          eq(aggregationRun.status, 'succeeded'),
        ),
      )
      .limit(1);
    if (succeeded === undefined) {
      throw new ConflictException(
        `The nightly aggregation of ${previousDay} has not succeeded, so the activity before ${asOfDate} is not complete.`,
      );
    }
  }

  private async featuresOf(
    courseRunId: string,
    asOfDate: string,
    startDate: string,
    daysSinceStart: number,
  ): Promise<LearnerFeatures[]> {
    const result = await this.database.$client.query<FeatureRow>(
      FEATURE_QUERY,
      [courseRunId, asOfDate, startDate, daysSinceStart],
    );
    return result.rows.map((row) => ({
      enrollmentId: row.enrollment_id,
      learnerId: row.learner_id,
      features: {
        days_since_start: daysSinceStart,
        click_count_total: Number(row.click_count_total),
        active_day_count: Number(row.active_day_count),
        click_count_last_7_days: Number(row.click_count_last_7_days),
        days_since_last_activity: Number(row.days_since_last_activity),
      },
    }));
  }

  /**
   * Writes the predictions and the run record in one transaction and returns
   * the run record's ID and how many predictions are new.
   */
  private async record(
    courseRunId: string,
    asOfDate: string,
    learners: LearnerFeatures[],
    startedAt: Date,
  ): Promise<{ runId: string; newPredictionCount: number }> {
    const client = await this.database.$client.connect();
    try {
      await client.query('begin');
      const inserted = await client.query(INSERT_QUERY, [
        courseRunId,
        asOfDate,
        this.model.modelVersion,
        learners.map((learner) => learner.enrollmentId),
        learners.map((learner) => learner.learnerId),
        learners.map((learner) => riskScore(this.model, learner.features)),
        learners.map((learner) => JSON.stringify(learner.features)),
        learners.map((learner) =>
          JSON.stringify(riskReasons(this.model, learner.features)),
        ),
      ]);
      const newPredictionCount = inserted.rowCount ?? 0;
      const run = await client.query<{ id: string }>(RUN_QUERY, [
        courseRunId,
        asOfDate,
        this.model.modelVersion,
        learners.length,
        newPredictionCount,
        startedAt,
      ]);
      await client.query('commit');
      client.release();
      return { runId: String(run.rows[0]?.id), newPredictionCount };
    } catch (error) {
      // A failed rollback means a broken connection: the pool drops it, and
      // the caller still gets the error that stopped the run.
      try {
        await client.query('rollback');
      } catch (rollbackError) {
        client.release(rollbackError as Error);
        throw error;
      }
      client.release();
      throw error;
    }
  }
}
