# ADR 0022: Prediction runs - one course run at a cutoff date, from day 7 to day 70

English | [한국어](0022-prediction-runs.ko.md)

- Status: Accepted
- Date: 2026-12-11

## Context

The model service computes a risk score for each learner of a course run, and the tutor uses the
risk scores to see, each week, which learners may need help.

The risk model is trained and evaluated in this way ([ADR 0019](0019-risk-model-training.md)):

- From day 7 to day 70 after the start of a course run, one snapshot day (counted from the start of
  the course run) is set each week, and the weekly snapshot is the learners' state on that day.
- The features use only the activity before the snapshot day.

Predictions have to follow the same way, so that the quality measured in the evaluation also holds
for real predictions. The way the model service is asked to predict has to meet these conditions:

1. The features of a prediction use only the activity before the time of the prediction, as in
   training.
2. The model service gives risk scores only in the range in which the model was evaluated, from day
   7 to day 70 after the start of the course run.
3. The same request gives the same result whenever it runs, so a prediction can be run again and
   checked later.
4. Sending the same request again, for example after a timeout, adds no second prediction for a
   learner.
5. One request predicts every learner of a course run, and the number of database queries does not
   grow with the number of learners.

## Decision

A **prediction run** predicts every learner of one course run at one **cutoff date** (as-of date).
The cutoff date is the boundary of the activity that goes into the prediction: a prediction uses the
activity up to the day before the cutoff date, and never the activity of the cutoff date itself or
later.

A client starts a prediction run with `POST /prediction-runs`:

The following table compares this choice with the other ways that were considered against
conditions 1 to 5.

| Condition | Course run at a cutoff date (chosen) | Course run at today's date | One learner per request | Day 71 on scored as day 70 |
| --- | --- | --- | --- | --- |
| 1. Only activity before the prediction | Yes | Yes | Yes | Yes |
| 2. Only days 7 to 70 | Yes | Yes | Yes | No: risk scores after day 70 were never evaluated |
| 3. Same result whenever it runs | Yes | No: the result depends on the day it runs | Yes | Yes |
| 4. A repeated request adds no predictions | Yes | Yes | Yes | Yes |
| 5. Query count independent of learner count | Yes | Yes | No: one request and one query per learner | Yes |

### What a prediction run does

`daysSinceStart` is the cutoff date turned into a day number counted from the start of the course
run. It is the snapshot day `d` of [ADR 0019](0019-risk-model-training.md) and equals the value of
the feature `days_since_start`. For a course run that starts on 2026-10-01, 2026-11-12 is day 42.

1. **Request check**: the model service rejects the request in these cases, in the format of
   [ADR 0005](0005-api-error-responses.md):

   | Case | Status |
   | --- | --- |
   | A field is invalid | 400 |
   | The course run does not exist | 404 |
   | The cutoff date is before day 7 or after day 70 | 422 |
   | The cutoff date is after today (UTC) | 422 |
   | No successful nightly aggregation of the day before is recorded (see [Dates](#dates)) | 409 |

2. **Learner selection**: the model service picks the learners who registered on or before the
   cutoff date and had not unregistered before it, the same rule as the training examples.
3. **Feature computation**: one SQL query computes the five features of every picked learner from
   `daily_activity`. The query uses only the activity up to the day before the cutoff date, and, as
   in training, counts the activity before the start of the course run as activity on day 0.
4. **Risk score computation**: the model service computes the risk score of each learner with the
   loaded model.
5. **Storing**: in one transaction, one SQL statement stores the predictions in the
   `risk_prediction` table ([ADR 0023](0023-risk-predictions-and-reasons.md)), and the run is
   recorded as one row in the `prediction_run` table ([Run records](#run-records)). A learner who
   already has a prediction for the same cutoff date and model version is skipped, so existing
   predictions never change. The `prediction_run` table, in contrast, gets one more row for every
   run, also when the same request comes again.

### Run records

The `prediction_run` table gets one row for each prediction run, and a recorded row is never
changed. The run record is written in the same transaction as the predictions, so it is undone
with them when storing the predictions fails, and a request rejected by the request check (400,
404, 409, 422) is never recorded. The at-risk learner API finds the latest run in this table
to build its list ([ADR 0026](0026-at-risk-learner-api.md)). From this table an operator can
see, for each course run, when it was predicted with which model version, and whether a run
followed a model rollback.

### Dates

The cutoff date, the days in `daily_activity` and the days of the nightly aggregation
([ADR 0015](0015-nightly-aggregation.md)) are all UTC dates. A prediction uses the activity up to
the day before the cutoff date, so the aggregation of that day has to finish before the prediction
run. The model service rejects the run when the `aggregation_run` table holds no successful run
for that day, because a prediction made before all the activity is in could not be corrected.

## Consequences

- No prediction is made for a cutoff date before day 7 or after day 70 of the course run,
  because the model's quality is not measured outside that range.
- A prediction run again for a past cutoff date gives the same result as the first time, as long
  as `daily_activity` and the enrollments are unchanged. A learner who unregistered and enrolled
  again, however, has a new registration time and is left out of the repeated run.
- The model service does not start prediction runs on its own, so an operator or a scheduler
  has to send one request per course run each week.
- Status 422 joins the error statuses of [ADR 0005](0005-api-error-responses.md), and the
  existing status 409 gets one more meaning:
  - 422: the request is well formed, but the cutoff date is outside the supported range of
    day 7 to day 70, or still to come.
  - 409: the aggregation of the day before the cutoff date has not finished yet, so the request
    cannot be processed. It can be retried once the aggregation is done.
