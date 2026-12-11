# ADR 0026: At-risk learner API - the highest risk scores of the latest prediction run

English | [한국어](0026-at-risk-learner-api.ko.md)

- Status: Accepted
- Date: 2026-12-11

## Context

The at-risk learner API shows a tutor the learners of a course run who may need help. A course run
is one run of a course from a set start date. The data are the predictions that the model service
recorded ([ADR 0023](0023-risk-predictions-and-reasons.md)). Predictions pile up week after week,
and a change of model version can split the predictions of one week between two versions. The API
has to meet these conditions:

1. The list is built only from the predictions of one week and one model version, so that the risk
   scores on it can be compared with one another.
2. The list puts the learners with the highest risk scores first, and the number of learners in a
   response has an upper limit.
3. The response holds the risk reasons of each learner, and the cutoff date and model version of the
   list.
4. One request reads the `risk_prediction` table with a single query, so that the query's
   performance can be measured and improved on its own.

## Decision

`GET /course-runs/:courseRunId/at-risk-learners` provides the list of learners in the **latest
prediction run of the course run** whose risk score is at least the **risk threshold**. The list is
sorted by risk score, highest first.

The following table compares this choice with the other ways that were considered against
conditions 1 to 4.

| Condition | Latest prediction run (chosen) | Latest prediction of each learner | Every prediction of the course run |
| --- | --- | --- | --- |
| 1. One week and one model version only | Yes | No: learners missing from the latest run show older weeks | No: weeks and model versions are mixed |
| 2. By risk score, bounded count | Yes | Yes | No: the list grows every week |
| 3. Risk reasons, cutoff date and model version | Yes | Yes, but a different date per learner | Yes |
| 4. One query on the table | Yes | Yes | Yes |

### Request

Two query parameters set the scope of the list.

- `minRiskScore`: only learners whose risk score is this value or more go on the list. The
  default is 0.5.
- `limit`: the number of learners in one response, 50 by default and 200 at most.

### Response

The response holds the learners of the course run's latest prediction run whose risk score is at
least the threshold, each with their risk reasons. The response follows these rules:

- **Choice of the latest run**: from the `prediction_run` table
  ([Run records](0022-prediction-runs.md#run-records) in ADR 0022), the run with the course run's
  latest cutoff date (`as_of_date`) is chosen, and the list holds only the predictions of that
  run's cutoff date and model version.
- **More than one run on the same date**: the run that finished last is chosen. A run again
  after a model rollback is an example ([ADR 0024](0024-model-loading-and-rollback.md)).
- **Order**: learners are ordered by risk score, highest first, and by `learnerId` when the
  scores are equal. The same request therefore always returns the same order.
- **No predictions**: a course run with no predictions yet gets an empty list.

## Consequences

- A tutor always sees a list built from the predictions of one week and one model version, and the
  response shows that cutoff date and model version.
- A learner who unregistered before the cutoff date of the latest prediction run is not in that run,
  so the learner is not on the list ([ADR 0022](0022-prediction-runs.md)).
- A response holds at most 200 learners whose risk score is at or above the threshold, highest score
  first. A higher threshold shortens the list.
