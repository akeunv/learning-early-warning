// The at-risk learner list in one statement (ADR 0026), kept in a module of its
// own so that the query measurement script (scripts/measurement/) runs the very
// text the API runs.
//
// `latest` picks the latest prediction run of the course run from the run
// records (ADR 0022): the latest cutoff date and, when that date has several
// runs, the run that finished last. The lateral subquery reads risk_prediction
// once for that run's learners at or above the threshold, with each listed
// prediction's weekly summary when it has one (ADR 0034); the left join keeps
// the run's row when none qualify. Parameters: $1 course run, $2 threshold,
// $3 limit.
export const AT_RISK_LEARNER_QUERY = `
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
       listed.risk_reasons,
       listed.summary,
       listed.summary_model,
       listed.summary_created_at
from latest
left join lateral (
  select prediction.learner_id, prediction.enrollment_id, prediction.risk_score,
         prediction.risk_reasons, summary.summary, summary.model as summary_model,
         summary.created_at as summary_created_at
  from risk_prediction prediction
  left join weekly_summary summary on summary.risk_prediction_id = prediction.id
  where prediction.course_run_id = $1
    and prediction.as_of_date = latest.as_of_date
    and prediction.model_version = latest.model_version
    and prediction.risk_score >= $2
  order by prediction.risk_score desc, prediction.learner_id
  limit $3
) listed on true
order by listed.risk_score desc, listed.learner_id`;
