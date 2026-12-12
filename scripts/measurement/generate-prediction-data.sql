-- Fills a measurement database with synthetic course runs, learners,
-- enrollments and weekly risk predictions for the at-risk learner query
-- measurement (docs/measurements/at-risk-query.md). Everything is synthetic.
--
-- Purpose:    give the at-risk learner query a table of millions of rows.
-- Parameters: psql variables course_run_count, enrollments_per_run and
--             week_count. Each enrollment gets one prediction a week with
--             model version measure-a; the last two weeks also get one with
--             measure-b, which finishes later, as after a model change.
--             The random values come from a fixed seed, so a run with the same
--             parameters gives the same scores. Ids are uuidv7 and differ.
-- Guard:      refuses any database whose name does not end in _measurement,
--             because it empties the tables first.
-- Example:    psql -v course_run_count=50 -v enrollments_per_run=10000 \
--               -v week_count=10 -f generate-prediction-data.sql \
--               postgres://app:...@127.0.0.1:5432/learning_early_warning_measurement

\set ON_ERROR_STOP on

do $$
begin
  if current_database() not like '%\_measurement' then
    raise exception 'This script empties tables; run it only on a database whose name ends in _measurement, not %.',
      current_database();
  end if;
end
$$;

truncate risk_prediction, prediction_run, daily_activity, submission, assessment,
  material, enrollment, learner, course_run, course cascade;

select setseed(0.42) \gset

insert into course (code) values ('MEASURE');

create temporary table measurement_course_run as
select run_number, uuidv7() as id
from generate_series(1, :course_run_count) as run_number;

insert into course_run (id, course_id, code, start_date, length_days)
select measurement_course_run.id,
       course.id,
       'R' || lpad(run_number::text, 3, '0'),
       date '2026-09-07',
       84
from measurement_course_run
cross join course;

create temporary table measurement_learner as
select learner_number, uuidv7() as id
from generate_series(1, :course_run_count * :enrollments_per_run) as learner_number;

insert into learner (id) select id from measurement_learner;

insert into enrollment (learner_id, course_run_id, registered_at)
select measurement_learner.id,
       measurement_course_run.id,
       timestamptz '2026-08-31 09:00:00+09'
from measurement_learner
join measurement_course_run
  on measurement_course_run.run_number
     = (measurement_learner.learner_number - 1) / :enrollments_per_run + 1
order by measurement_learner.learner_number;

-- One statement per prediction run week, in time order, as the model service
-- writes them: all course runs for a week, then the next week.
create temporary table measurement_prediction_week as
select week_number,
       date '2026-09-07' + 7 * week_number as as_of_date,
       model_version
from generate_series(1, :week_count) as week_number
cross join (values ('measure-a'), ('measure-b')) as version (model_version)
where model_version = 'measure-a' or week_number > :week_count - 2;

select format(
  $insert$
  insert into risk_prediction
    (enrollment_id, learner_id, course_run_id, as_of_date, model_version,
     risk_score, features, risk_reasons, predicted_at)
  select scored.id,
         scored.learner_id,
         scored.course_run_id,
         %1$L::date,
         %2$L,
         scored.risk_score,
         jsonb_build_object(
           'days_since_start', %3$s,
           'active_day_count', floor(random() * %3$s)::int,
           'click_count_total', floor(random() * 50 * %3$s)::int,
           'click_count_last_7_days', floor(random() * 120)::int,
           'days_since_last_activity', floor(random() * %3$s)::int),
         case when scored.risk_score >= 0.5
           then jsonb_build_array(
             jsonb_build_object('feature', 'days_since_last_activity',
                                'value', floor(random() * %3$s)::int),
             jsonb_build_object('feature', 'click_count_last_7_days',
                                'value', floor(random() * 20)::int))
           else '[]'::jsonb
         end,
         %1$L::date + time '03:00' + %4$s * interval '1 hour'
  from (
    select enrollment.id, enrollment.learner_id, enrollment.course_run_id,
           random() as risk_score
    from enrollment
    order by enrollment.course_run_id, enrollment.id
  ) as scored
  $insert$,
  as_of_date, model_version, 7 * week_number,
  case model_version when 'measure-a' then 0 else 6 end)
from measurement_prediction_week
order by week_number, model_version
\gexec

insert into prediction_run
  (course_run_id, as_of_date, model_version, learner_count,
   new_prediction_count, started_at, finished_at)
select measurement_course_run.id,
       week.as_of_date,
       week.model_version,
       :enrollments_per_run,
       :enrollments_per_run,
       week.as_of_date + time '03:00' + offset_hours * interval '1 hour',
       week.as_of_date + time '03:01' + offset_hours * interval '1 hour'
from measurement_prediction_week as week
cross join lateral (
  select case week.model_version when 'measure-a' then 0 else 6 end
    as offset_hours
) as run_offset
cross join measurement_course_run
order by week.week_number, week.model_version, measurement_course_run.run_number;

analyze;

select (select count(*) from enrollment) as enrollments,
       (select count(*) from risk_prediction) as predictions,
       (select count(*) from prediction_run) as prediction_runs,
       pg_size_pretty(pg_total_relation_size('risk_prediction')) as prediction_table_size;
