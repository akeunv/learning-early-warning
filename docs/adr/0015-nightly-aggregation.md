# ADR 0015: Nightly aggregation - recompute one UTC day and replace it in one transaction

English | [한국어](0015-nightly-aggregation.ko.md)

- Status: Accepted
- Date: 2026-12-09

## Context

The nightly aggregation counts the learning events stored in MongoDB for each day and writes the
counts to the PostgreSQL table `daily_activity`. The risk model, which predicts how likely each
learner is to drop out, uses these counts as its input when it makes predictions for the learners in
the service. The model learns from the `studentVle` table in the Open University Learning Analytics
Dataset (OULAD), which holds one click count for each combination of student, learning material and
day, not the single clicks. The learners in the service are not in OULAD, and their activity reaches
the service only as single learning events. The aggregation therefore turns these events into the
shape of `studentVle`: `daily_activity` has one row for each combination of learner, learning
material and day, and each row holds a click count, the number of learning events that the learner
left on that material on that day. With this shape, the model builds its input features for
predictions in the same way as in training.

The nightly aggregation also has to handle late events and runs that fail halfway. A late event
arrives after the run for the day on which it happened. For example, a device that was offline sends
the events from that time only after it connects again. A run that fails halfway stops before it
finishes, for example because MongoDB or PostgreSQL does not answer. The way the aggregation writes
the table has to meet these conditions:

1. Running the aggregation for the same day again gives the same rows.
2. A late event can be counted by running its day again.
3. A run replaces a whole day or changes nothing, so the table never holds half a day.
4. Each run leaves a record of the day it covered, whether it succeeded, how many events it read and
   how many it skipped, which operators can read.
5. An event whose learner or material PostgreSQL does not know does not stop the run.

## Decision

Each run counts all events of one UTC day again and replaces that day's rows in one PostgreSQL
transaction. The following table compares this choice with the other ways that were considered
against conditions 1 to 5.

| Condition | Recompute the day, replace in one transaction (chosen) | Add the events since the last run | Count on every insert in MongoDB |
| --- | --- | --- | --- |
| 1. Same rows on a second run | Yes | No: a second run adds the counts again | No: a retried insert can count twice |
| 2. Late events counted by a rerun | Yes | Yes, with a stored position per run | Yes, without a rerun |
| 3. Whole day or nothing | Yes: one transaction | Yes | No: the counts change event by event |
| 4. A record per run | Yes: `aggregation_run` | Yes | No: there are no runs |
| 5. Unknown learner or material | Skipped, and the number recorded | Skipped, and the number recorded | Needs a lookup on every insert |

A day is a UTC day, from 00:00 to 24:00 UTC, and a run for one day takes four steps. Steps 2 to 4
run inside one transaction.

1. It finds the events that happened on the day in MongoDB through the index on `occurredAt`, and
   counts the events for each pair of learner and learning material with an aggregation pipeline.
   These numbers are the click counts.
2. It opens a PostgreSQL transaction and takes the advisory lock for the day.
3. It deletes all of the day's `daily_activity` rows and inserts one row for each pair counted in
   step 1, except the pairs whose learner or learning material is not in PostgreSQL.
4. It adds a row with the status `succeeded` to the table `aggregation_run` and commits the
   transaction. The row holds the number of events read, the number of rows written and the number
   of events skipped, which is the sum of the events of the pairs skipped in step 3.

The advisory lock of step 2 keeps two runs for the same day from changing the table at the same
time. An advisory lock is a PostgreSQL lock on a key that the application chooses, and the
aggregation makes the key from the date. If two runs for the same day start at the same time, the
second run waits at step 2 until the first run's transaction ends. Without such a lock, the two runs
could delete and insert the day's rows at the same time, and one of them could fail on a duplicate
primary key.

Step 3 skips the pairs with an unknown learner or learning material because of the foreign keys of
`daily_activity`: the columns `learner_id` and `material_id` refer to the tables `learner` and
`material`. The API checks only the format of an event, not whether its learner and material are in
PostgreSQL, so MongoDB can hold events with unknown IDs. A row for such an event would break a
foreign key and roll back the whole transaction, so one such event would stop the run for the whole
day. The run records the number of skipped events because without it these events would be missing
from `daily_activity` without any sign. With the number in `aggregation_run`, an operator can see
that events were left out and look for the cause, such as a learner who is not registered yet or a
wrong ID from a client. Once the learner is registered, aggregating the day again counts those
events.

A failure at any step leaves the day's earlier rows in `daily_activity`. A failure before the
transaction opens (step 1) has changed nothing yet, and a failure inside the transaction (steps 2 to
4) rolls the transaction back, which undoes both the deletion of the day's rows and the insertion of
the new rows in step 3. The failed run then adds a row with the status `failed` to `aggregation_run`
outside the transaction. The number of events read, the number of rows written and the number of
events skipped in that row are empty (`NULL`), because the run did not finish counting.

A BullMQ job scheduler in the worker process starts the scheduled runs. Every day at 02:00 UTC, the
scheduler starts a run for the previous UTC day. Running two hours after the day ends gives events
from the end of the day time to arrive before they are counted. Apart from these scheduled runs, an
operator can aggregate any day with `node dist/cli/aggregate.js --date YYYY-MM-DD`, for example to
repeat a day whose run failed or to count events that arrived after 02:00 UTC.

## Consequences

- Running a day again is safe, so the same command recovers from a failed run and counts late
  events.
- An event that arrives after 02:00 UTC on the next day is missing from `daily_activity` until its
  day is aggregated again.
- Days follow UTC, which is 9 hours behind Korean time. An event at 08:00 on 2 March in Korea
  happened at 23:00 on 1 March in UTC, so it is counted in the row for 1 March.
- Each run reads the whole day again, so its time grows with the number of events in the day, not
  with the number of new events.
