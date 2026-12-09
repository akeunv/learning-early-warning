# ADR 0012: Learning event ingestion - idempotency by the client's event ID

English | [한국어](0012-learning-event-idempotency.ko.md)

- Status: Accepted
- Date: 2026-12-09

## Context

Learning event ingestion can receive the same event again, in two ways. The first is a resend by the
client: a client that gets no answer, or a 503, sends the same events again. The second is a rerun
of a job: if the worker process (the worker below) writes an event to MongoDB and then stops before
BullMQ marks the job done, the worker runs the job again after it restarts.

If a repeated event were stored as well, the nightly aggregation would count one learning activity
twice. The risk model, which predicts how likely each learner is to drop out, would then get more
activity as input than the learner showed. Ingestion therefore has to be idempotent: that is,
handling the same event twice must have the same effect as handling it once. The way ingestion
recognizes a repeated event has to meet these conditions:

1. An event that a client sends twice is stored once.
2. A job that the worker runs a second time after a write that succeeded stores nothing new.
3. Condition 1 and condition 2 still hold after the queue no longer has the job, for example after
   BullMQ removes a completed job or after the Redis data is gone.
4. Before writing an event to MongoDB, the worker does not run a separate query to see whether the
   event is already stored. This is because such a query would add one MongoDB request per event,
   and when two jobs that carry the same event run at the same time, each can query before the other
   has written, so the event can be stored twice.

## Decision

Every event carries an `eventId` that the client chooses, a UUID under the event contract
([ADR 0014](0014-learning-event-contract.md)). The API uses the event ID as the BullMQ job ID, and
the worker uses it as the MongoDB document ID (`_id`). The following table compares this choice with
the other ways that were considered against conditions 1 to 4.

| Condition | Client event ID as job ID and `_id` (chosen) | ID made by the API | Set of seen IDs in Redis | Unique index on another field |
| --- | --- | --- | --- | --- |
| 1. Client sends twice | Yes | No: each request makes new IDs | Yes | Yes |
| 2. Job runs twice | Yes | Yes | Yes | Yes |
| 3. After the queue forgets | Yes: MongoDB decides | Yes | No: the set lives in Redis | Yes |
| 4. No query before a write | Yes: `_id` is already unique | Yes | No: one more Redis command | Yes, but one more index |

The two IDs work at different points. While a job with the same ID is still in the queue, BullMQ
does not add the job again, so a repeated request makes no new work. BullMQ keeps a completed job
for 24 hours and then removes it. After that, a repeated event becomes a new job, and the MongoDB
insert fails with a duplicate key error (code 11000). That error means the event is already stored,
so the worker does not fail the job: it logs the event ID as a duplicate and completes the job. If
the worker failed the job, BullMQ would try the already stored event five times and then move the
job to the failed set ([ADR 0013](0013-learning-event-retries.md)), where jobs that need no
attention would pile up. MongoDB's unique `_id` is therefore what guarantees one stored copy, and
the job ID only saves work.

## Consequences

- A client that gets no answer, or a 503, sends the same request again as it is, without first
  finding out which events were stored, and the events that were already stored are not stored
  again. A request answered with 400 gets the same answer when it is sent again, so the client has
  to fix the fields that failed the check first ([ADR 0011](0011-learning-event-queue.md)).
- The first stored copy of an event ID stays. A later event with the same ID and different values is
  not stored and appears in the worker log as a duplicate, so clients have to make a new ID for
  every event.
- The guarantee covers the raw store. The nightly aggregation counts the stored events, so a
  repeated event is not counted twice either.
