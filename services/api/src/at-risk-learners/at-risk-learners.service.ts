import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DATABASE, type Database } from '../database/database.module.js';
import { courseRun } from '../database/schema.js';
import type { RiskReason } from '../model-service/risk-model.js';
import { AT_RISK_LEARNER_QUERY } from './at-risk-learners.query.js';

/** A summary written by an LLM, marked as such with its model (ADR 0034). */
export interface WeeklySummary {
  text: string;
  generatedBy: 'llm';
  model: string;
  generatedAt: string;
}

export interface AtRiskLearner {
  learnerId: string;
  enrollmentId: string;
  riskScore: number;
  riskReasons: RiskReason[];
  /** null until the weekly summary job has written one for this prediction. */
  weeklySummary: WeeklySummary | null;
}

export interface AtRiskLearnerList {
  courseRunId: string;
  /** null when the course run has no prediction yet. */
  asOfDate: string | null;
  modelVersion: string | null;
  learners: AtRiskLearner[];
}

interface ListRow {
  as_of_date: string;
  model_version: string;
  learner_id: string | null;
  enrollment_id: string | null;
  risk_score: number | null;
  risk_reasons: RiskReason[] | null;
  summary: string | null;
  summary_model: string | null;
  summary_created_at: Date | null;
}

/** The learners a tutor may want to look at first (ADR 0026). */
@Injectable()
export class AtRiskLearnersService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  async list(
    courseRunId: string,
    minRiskScore: number,
    limit: number,
  ): Promise<AtRiskLearnerList> {
    const [run] = await this.database
      .select({ id: courseRun.id })
      .from(courseRun)
      .where(eq(courseRun.id, courseRunId));
    if (run === undefined) {
      throw new NotFoundException(`Course run ${courseRunId} does not exist.`);
    }

    const { rows } = await this.database.$client.query<ListRow>(
      AT_RISK_LEARNER_QUERY,
      [courseRunId, minRiskScore, limit],
    );
    const [first] = rows;
    return {
      courseRunId,
      asOfDate: first?.as_of_date ?? null,
      modelVersion: first?.model_version ?? null,
      learners: rows.flatMap((row) =>
        row.learner_id === null
          ? []
          : [
              {
                learnerId: row.learner_id,
                enrollmentId: String(row.enrollment_id),
                riskScore: Number(row.risk_score),
                // jsonb stores object keys in an order of its own; the
                // response lists them as ADR 0023 does.
                riskReasons: (row.risk_reasons ?? []).map((reason) => ({
                  feature: reason.feature,
                  value: reason.value,
                })),
                weeklySummary: weeklySummaryOf(row),
              },
            ],
      ),
    };
  }
}

/** The three summary columns are all set or all null, by the left join. */
function weeklySummaryOf(row: ListRow): WeeklySummary | null {
  if (
    row.summary === null ||
    row.summary_model === null ||
    row.summary_created_at === null
  ) {
    return null;
  }
  return {
    text: row.summary,
    generatedBy: 'llm',
    model: row.summary_model,
    generatedAt: row.summary_created_at.toISOString(),
  };
}
