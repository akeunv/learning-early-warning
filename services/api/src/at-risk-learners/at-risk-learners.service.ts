import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DATABASE, type Database } from '../database/database.module.js';
import { courseRun } from '../database/schema.js';
import type { RiskReason } from '../model-service/risk-model.js';
import { AT_RISK_LEARNER_QUERY } from './at-risk-learners.query.js';

export interface AtRiskLearner {
  learnerId: string;
  enrollmentId: string;
  riskScore: number;
  riskReasons: RiskReason[];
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
              },
            ],
      ),
    };
  }
}
