import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DATABASE, type Database } from '../database/database.module.js';
import { courseRun } from '../database/schema.js';
import type { RiskReason } from '../model-service/risk-model.js';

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

// One statement (ADR 0026). `latest` picks the latest prediction run of the
// course run from the run records (ADR 0022): the latest cutoff date and, when
// that date has several runs, the run that finished last. The lateral subquery
// reads risk_prediction once for that run's learners at or above the
// threshold; the left join keeps the run's row when none qualify. Parameters:
// $1 course run, $2 threshold, $3 limit.
const LIST_QUERY = `
with latest as (
  select as_of_date, model_version
  from prediction_run
  where course_run_id = $1
  order by as_of_date desc, finished_at desc, id desc
  limit 1
)
select latest.as_of_date::text as as_of_date,
       latest.model_version,
       listed.learner_id,
       listed.enrollment_id,
       listed.risk_score,
       listed.risk_reasons
from latest
left join lateral (
  select learner_id, enrollment_id, risk_score, risk_reasons
  from risk_prediction
  where course_run_id = $1
    and as_of_date = latest.as_of_date
    and model_version = latest.model_version
    and risk_score >= $2
  order by risk_score desc, learner_id
  limit $3
) listed on true
order by listed.risk_score desc, listed.learner_id`;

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

    const { rows } = await this.database.$client.query<ListRow>(LIST_QUERY, [
      courseRunId,
      minRiskScore,
      limit,
    ]);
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
