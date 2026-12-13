import { sql } from 'drizzle-orm';
import {
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { FeatureValues, RiskReason } from '../model-service/risk-model.js';

// Table and column names follow the project glossary; the comments name the
// OULAD table each one mirrors so that the model features map back to it.

const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`);

const timestampWithZone = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'date' });

/** OULAD `courses.code_module`. */
export const course = pgTable('course', {
  id: id(),
  code: text('code').notNull().unique(),
});

/** OULAD `courses.code_presentation`: one run of a course. */
export const courseRun = pgTable(
  'course_run',
  {
    id: id(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => course.id),
    code: text('code').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    lengthDays: integer('length_days').notNull(),
  },
  (table) => [unique().on(table.courseId, table.code)],
);

/** OULAD `studentInfo.id_student`. Holds no name or other identifying data. */
export const learner = pgTable('learner', {
  id: id(),
  createdAt: timestampWithZone('created_at').notNull().defaultNow(),
});

/** OULAD `studentRegistration`. */
export const enrollment = pgTable(
  'enrollment',
  {
    id: id(),
    learnerId: uuid('learner_id')
      .notNull()
      .references(() => learner.id),
    courseRunId: uuid('course_run_id')
      .notNull()
      .references(() => courseRun.id),
    registeredAt: timestampWithZone('registered_at').notNull().defaultNow(),
    unregisteredAt: timestampWithZone('unregistered_at'),
  },
  (table) => [
    unique().on(table.learnerId, table.courseRunId),
    index().on(table.courseRunId),
  ],
);

/** OULAD `vle`: one learning material site. */
export const material = pgTable(
  'material',
  {
    id: id(),
    courseRunId: uuid('course_run_id')
      .notNull()
      .references(() => courseRun.id),
    activityType: text('activity_type').notNull(),
    title: text('title').notNull(),
  },
  (table) => [index().on(table.courseRunId)],
);

export const assessmentType = pgEnum('assessment_type', ['TMA', 'CMA', 'Exam']);

/** OULAD `assessments`. `weight` is a percentage of the run's grade. */
export const assessment = pgTable(
  'assessment',
  {
    id: id(),
    courseRunId: uuid('course_run_id')
      .notNull()
      .references(() => courseRun.id),
    assessmentType: assessmentType('assessment_type').notNull(),
    dueAt: timestampWithZone('due_at').notNull(),
    weight: integer('weight').notNull(),
  },
  (table) => [index().on(table.courseRunId)],
);

/** OULAD `studentAssessment`. `score` stays empty until the work is graded. */
export const submission = pgTable(
  'submission',
  {
    id: id(),
    assessmentId: uuid('assessment_id')
      .notNull()
      .references(() => assessment.id),
    learnerId: uuid('learner_id')
      .notNull()
      .references(() => learner.id),
    submittedAt: timestampWithZone('submitted_at').notNull().defaultNow(),
    score: integer('score'),
  },
  (table) => [
    unique().on(table.assessmentId, table.learnerId),
    index().on(table.learnerId),
  ],
);

/**
 * OULAD `studentVle`: clicks per learner, material and UTC day, which the
 * nightly aggregation writes from the learning events. OULAD counts days from
 * the start of the course run; `activity_date` is the calendar date instead.
 */
export const dailyActivity = pgTable(
  'daily_activity',
  {
    learnerId: uuid('learner_id')
      .notNull()
      .references(() => learner.id),
    materialId: uuid('material_id')
      .notNull()
      .references(() => material.id),
    activityDate: date('activity_date', { mode: 'string' }).notNull(),
    clickCount: integer('click_count').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.learnerId, table.materialId, table.activityDate],
    }),
    index().on(table.activityDate),
  ],
);

export const aggregationRunStatus = pgEnum('aggregation_run_status', [
  'succeeded',
  'failed',
]);

/**
 * One run of the nightly aggregation for one UTC day, for the operators. The
 * counts stay empty when the run failed.
 */
export const aggregationRun = pgTable(
  'aggregation_run',
  {
    id: id(),
    activityDate: date('activity_date', { mode: 'string' }).notNull(),
    status: aggregationRunStatus('status').notNull(),
    startedAt: timestampWithZone('started_at').notNull(),
    finishedAt: timestampWithZone('finished_at').notNull(),
    /** Learning events of the day in MongoDB. */
    eventsRead: integer('events_read'),
    /** daily_activity rows written for the day. */
    rowsWritten: integer('rows_written'),
    /** Events whose learner or material is not in PostgreSQL. */
    eventsSkipped: integer('events_skipped'),
  },
  (table) => [index().on(table.activityDate, table.startedAt)],
);

/**
 * One row per prediction run that succeeded, added and never changed (ADR
 * 0022). The at-risk learner list takes the latest run of a course run from
 * here, so a run again after a model rollback brings that version back.
 */
export const predictionRun = pgTable(
  'prediction_run',
  {
    id: id(),
    courseRunId: uuid('course_run_id')
      .notNull()
      .references(() => courseRun.id),
    asOfDate: date('as_of_date', { mode: 'string' }).notNull(),
    modelVersion: text('model_version').notNull(),
    learnerCount: integer('learner_count').notNull(),
    newPredictionCount: integer('new_prediction_count').notNull(),
    startedAt: timestampWithZone('started_at').notNull(),
    finishedAt: timestampWithZone('finished_at').notNull(),
  },
  (table) => [
    // The at-risk learner list finds the latest run of a course run here (ADR
    // 0027). NULLS FIRST matches the query's `order by ... desc`.
    index('prediction_run_latest_index').on(
      table.courseRunId,
      table.asOfDate.desc().nullsFirst(),
      table.finishedAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
  ],
);

/**
 * One risk prediction per enrollment, cutoff date and model version, which the
 * model service writes (ADR 0023). `learner_id` and `course_run_id` repeat the
 * enrollment's values so that the at-risk learner list reads this table alone.
 */
export const riskPrediction = pgTable(
  'risk_prediction',
  {
    id: id(),
    enrollmentId: uuid('enrollment_id')
      .notNull()
      .references(() => enrollment.id),
    learnerId: uuid('learner_id')
      .notNull()
      .references(() => learner.id),
    courseRunId: uuid('course_run_id')
      .notNull()
      .references(() => courseRun.id),
    asOfDate: date('as_of_date', { mode: 'string' }).notNull(),
    modelVersion: text('model_version').notNull(),
    riskScore: doublePrecision('risk_score').notNull(),
    features: jsonb('features').$type<FeatureValues>().notNull(),
    riskReasons: jsonb('risk_reasons').$type<RiskReason[]>().notNull(),
    predictedAt: timestampWithZone('predicted_at').notNull().defaultNow(),
  },
  (table) => [
    unique().on(table.enrollmentId, table.asOfDate, table.modelVersion),
    // The at-risk learner list reads one run's rows in list order (ADR 0027).
    // Named here because the generated name passes PostgreSQL's 63-byte limit;
    // NULLS FIRST matches the query's `order by risk_score desc`.
    index('risk_prediction_at_risk_learner_list_index').on(
      table.courseRunId,
      table.asOfDate,
      table.modelVersion,
      table.riskScore.desc().nullsFirst(),
      table.learnerId,
    ),
    check(
      'risk_prediction_risk_score_range',
      sql`${table.riskScore} >= 0 and ${table.riskScore} <= 1`,
    ),
  ],
);

/**
 * At most one weekly summary per risk prediction, which the summary job writes
 * (ADR 0034). The unique key on the prediction ID also serves the join of the
 * at-risk learner list.
 */
export const weeklySummary = pgTable('weekly_summary', {
  id: id(),
  riskPredictionId: uuid('risk_prediction_id')
    .notNull()
    .unique()
    .references(() => riskPrediction.id),
  summary: text('summary').notNull(),
  /** The model that the provider reports for the response. */
  model: text('model').notNull(),
  /** The version of contracts/weekly-summary/ that produced the summary (ADR 0033). */
  promptVersion: text('prompt_version').notNull(),
  createdAt: timestampWithZone('created_at').notNull().defaultNow(),
});
