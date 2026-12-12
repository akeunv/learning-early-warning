# ADR 0027: At-risk learner query - a composite index in list order and a latest-run index

English | [한국어](0027-at-risk-learner-query-index.ko.md)

- Status: Accepted
- Date: 2026-12-12

## Context

The at-risk learner query builds the list of the at-risk learner API
([ADR 0026](0026-at-risk-learner-api.md)) in one SQL statement. The query first picks the latest
prediction run of the course run from `prediction_run` ([ADR 0022](0022-prediction-runs.md)), and
then reads that run's predictions from `risk_prediction`. `risk_prediction` gains one row per
enrollment each time predictions run for a new cutoff date or a new model version, and keeps the
rows of earlier dates and versions ([ADR 0023](0023-risk-predictions-and-reasons.md)).

An index is a sorted copy of some columns of a table, stored with the location of each row, so that
a query finds the rows it needs without reading the whole table. Neither table has an index that
finds rows by course run, so the query reads both tables in full on every run. In the measurement
with 6 million predictions, the median execution time was about 0.5 seconds.

The index has to meet these conditions:

1. The query reads only the rows of one course run, so that the time of a request does not
   grow as weeks of predictions pile up.
2. The query reads only as many learners as the request asks for and stops. For this the rows of the
   index sit in list order: highest risk score first, and by learner among equal scores.
3. When a model change or a rollback ([ADR 0024](0024-model-loading-and-rollback.md)) and a rerun of
   the same cutoff date leave two model versions on that date, the query does not read the rows of
   the other version.
4. An index earns its size. The model service updates every index each time it stores a prediction,
   so an index that a measurement does not show as faster is left out.

## Decision

Two indexes are added in a migration of their own.

1. `risk_prediction` gets a composite index on **course run, cutoff date, model version, risk score
   (highest first) and learner**, in this order. A composite index sorts by its columns from the
   first onwards, so the rows with the same course run, cutoff date and model version sit together,
   in list order.
2. `prediction_run` gets an index on **course run, cutoff date (latest first), finish time (latest
   first) and run ID (highest first)**. This is the order in which the query picks the latest run,
   so the query reads only the first entry of the course run.

The setups compared were measured on synthetic data in the local PostgreSQL 18.7. The data
holds 6 million predictions: 5 million from 10 weeks of predictions for 50 course runs with 10,000
enrollments each, and 1 million from predicting the last 2 weeks again with a second model version.
The method and the results of each setup are in
[At-risk learner query measurement](../measurements/at-risk-query.md). The following table compares
the setups against conditions 1 to 4.

| Condition | Both indexes (chosen) | Composite index only | Without model version | With `INCLUDE` |
| --- | --- | --- | --- | --- |
| 1. Reads one course run only | Yes | No: reads the run records of every course run | Yes | Yes |
| 2. Stops at the requested number | Yes | Yes | Yes | Yes |
| 3. No rows of the other version | Yes | Yes | No: reads them and drops them | Yes |
| 4. Earns its size | Yes | Yes | Yes | No: 2.3 times the size, about 0.01 ms apart |

### Setups not chosen

- **Composite index only**: the composite index without the `prediction_run` index. The query
  reads and sorts the run records of every course run, and in the measurement it was slower than
  with both indexes.
- **Without model version**: the composite index without the model version column. On a
  date with two model versions the query reads the rows of both versions and drops the rows of the
  other version.
- **With `INCLUDE`**: the composite index with the enrollment and the risk reasons added through
  `INCLUDE`. The query need not read the table, but the index is 2.3 times the size and saved about
  0.01 ms.
- **Partial index**: an index of the rows with a risk score at or above the default risk
  threshold of 0.5, not measured. The risk threshold is a request parameter, and a request with
  a threshold below 0.5 cannot use that index.

## Consequences

- The query picks the latest run from one entry of the `prediction_run` index and reads
  only the index entries and the rows of the listed learners in that run. In the measurement
  the median went down to under 0.1 ms.
- In the measurement data the composite index is about 20% of the size of the table. The
  model service also updates this index each time it stores a prediction. The `prediction_run`
  index gains one entry per prediction run.
- The measured times come from one PC and synthetic data, after running the same query twice
  first. These times show the difference between the setups and are not the response
  time in a deployed environment.
