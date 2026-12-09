# ADR 0011: Learning event ingestion - a BullMQ queue between the API and MongoDB

English | [한국어](0011-learning-event-queue.ko.md)

- Status: Accepted
- Date: 2026-12-09

## Context

Learning event ingestion takes the learning events that clients send to `POST /learning-events` and
stores them in MongoDB, the raw store that keeps each event as it arrived. A learning event is one
action of a learner, such as one view of a learning material. Later, the nightly aggregation counts
the stored events per day and writes the counts to the `daily_activity` table of PostgreSQL. Clients
send events in large numbers and expect a quick answer. MongoDB, however, stops for a moment when it
is upgraded or its host restarts, and it slows down when many writes arrive at once. The path from
the API to MongoDB has to meet these conditions:

1. An event that the API has accepted is not lost while MongoDB is down or restarting.
2. The API's response time does not depend on how long MongoDB takes to write.
3. A write that fails is tried again after a delay, and a write that keeps failing is kept with its
   reason.
4. The path runs in the docker compose stack, in the tests through Testcontainers, and on the one
   EC2 host of the runtime layer, without a cloud service.

## Decision

The API puts each accepted event on a BullMQ queue in Redis and answers `202 Accepted`, and a worker
process takes the events from the queue and writes them to MongoDB. BullMQ is a Node.js job queue
library that keeps its jobs, the units of work, in Redis. The worker process (the worker below) is
the process that takes jobs from a queue and runs them. The following table compares this choice
with the other ways that were considered against conditions 1 to 4. For condition 3, the table also
shows whether the queue provides retries and kept failures or the worker's code has to implement
them.

| Condition | BullMQ on Redis (chosen) | API writes to MongoDB | Kafka | RabbitMQ | Amazon SQS |
| --- | --- | --- | --- | --- | --- |
| 1. Accepted events survive a MongoDB outage | Yes: jobs wait in Redis | No: the request fails | Yes | Yes | Yes |
| 2. Response time apart from MongoDB | Yes | No | Yes | Yes | Yes |
| 3. Retries with delay and kept failures | Yes: job options | No | The worker implements them | Partly: delayed retries need extra queues | Partly: a fixed delay and a dead-letter queue |
| 4. Runs without a cloud service | Yes: one Redis container | Yes | Yes: one broker container | Yes: one broker container | No: an AWS service |

`POST /learning-events` takes 1 to 100 events in one request. The API checks every event against the
event contract ([ADR 0014](0014-learning-event-contract.md)) before it adds any job. If one event
fails the check, the API answers `400 Bad Request` for the whole request and adds no job. The answer
names each field that failed the check by its path in the request, such as `events.1.occurredAt`, so
the client can tell which field of which event to fix. No event of the request is in the queue, so
the client fixes those fields and sends the whole request again. The answer `202 Accepted` with
`{ "accepted": n }` means that the events are in the queue, not yet in MongoDB.

When Redis does not answer, the API answers `503 Service Unavailable` without waiting, and
`GET /health/ready` answers 503 as well, because the readiness check covers Redis next to
PostgreSQL. BullMQ sends the jobs of one request to Redis together but not as one transaction, so a
Redis failure in the middle of a request can leave some of its events in the queue. The client then
sends the whole request again, and the event ID keeps the events that were already queued from being
stored twice ([ADR 0012](0012-learning-event-idempotency.md)).

Redis keeps the queue in memory, and the stack turns on its append-only file with a write to disk
every second, so jobs survive a restart of the Redis container. The worker writes each event to the
MongoDB collection `learning_events` and never changes a stored event.

## Consequences

- Clients get an answer that does not wait for MongoDB, and a MongoDB restart delays the stored
  events instead of failing the requests.
- An event answered with 202 is not yet readable in MongoDB. The time until it is depends on the
  length of the queue and on the worker.
- Redis is one more server that the stack runs and keeps healthy. If the Redis host stops without
  warning, jobs from the last second before the stop can be lost, because the append-only file
  writes to disk once a second.
- Retries and failed jobs follow BullMQ's job options, which
  [ADR 0013](0013-learning-event-retries.md) sets.
