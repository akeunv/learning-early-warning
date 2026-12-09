# ADR 0016: Worker process - the API image run as a separate process

English | [한국어](0016-worker-process.ko.md)

- Status: Accepted
- Date: 2026-12-09

## Context

The worker process (the worker below) runs the jobs of the two BullMQ queues: the `learning-events`
queue, whose jobs store learning events in MongoDB ([ADR 0011](0011-learning-event-queue.md)), and
the `nightly-aggregation` queue, whose jobs run the nightly aggregation
([ADR 0015](0015-nightly-aggregation.md)). Node.js runs a process's JavaScript on one thread. If the
worker ran inside the API process, requests to the API would wait without an answer while the worker
used that thread. The way the worker runs has to meet these conditions:

1. A long queue or a long aggregation does not slow down the API's answers.
2. The worker can be restarted, and its number of containers changed, apart from the API.
3. The worker adds no second image to build, scan and publish.

## Decision

The worker runs as its own process from the API image, started with `node dist/worker.js` instead of
`node dist/main.js`, as the `worker` service of the docker compose stack. The following table
compares this choice with the other ways that were considered against conditions 1 to 3.

| Condition | API image, separate process (chosen) | Inside the API process | Separate package and image |
| --- | --- | --- | --- |
| 1. API answers apart from the worker | Yes | No: one thread for both | Yes |
| 2. Restarted and its containers scaled apart | Yes | No | Yes |
| 3. No second image | Yes | Yes | No |

The worker reads `DATABASE_URL`, `REDIS_URL` and `MONGODB_URL`, and the API process reads
`DATABASE_URL` and `REDIS_URL`, so only the worker connects to MongoDB. The worker answers no
requests, so it opens no port. When the worker starts, it creates or updates the job scheduler of
the nightly aggregation, and creates one BullMQ `Worker` object for each of the two queues. Both
objects run inside the same worker process.

`docker compose stop` and a container restart send the worker the `SIGTERM` signal, the operating
system's request to a process to finish its work and exit. On `SIGTERM`, the worker stops taking new
jobs, waits for the jobs that are running, and closes its connections. If the worker exits on an
error, docker compose starts its container again (`restart: unless-stopped`).

## Consequences

- The API keeps answering while the worker is busy or stopped, and accepted events wait in the
  queue until the worker runs again.
- The stack has one more container. The API and the worker share one build, one image scan and one
  image tag, so they always run the same code version.
- The worker's state shows in its container state and in the job counts of each BullMQ queue,
  instead of in an HTTP health check.
