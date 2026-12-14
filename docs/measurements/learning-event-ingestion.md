# Learning event ingestion load measurement

English | [한국어](learning-event-ingestion.ko.md)

This measurement sends learning events to `POST /learning-events` at a fixed rate with k6, and
measures the response time of the API and the number of events that build up in the queue between
the API and the worker ([ADR 0011](../adr/0011-learning-event-queue.md)). At up to 3,000 events a
second, the API accepted every request and answered 95% of them within 3 ms, and the worker emptied
the queue after the load stopped.

## Environment and setup

The environment and setup are as follows.

| Item | Value |
| --- | --- |
| Environment | The PC of [At-risk learner query measurement](at-risk-query.md), local Docker Compose |
| k6 | 2.4.0, run from its Docker image on the same network as the API |
| Event store | A separate MongoDB database, `learning_early_warning_measurement` |
| Worker | One process that stores the events one after another (the default of the stack) |
| Request body | 10 synthetic `material_viewed` events with new event IDs, checked against the learning event contract ([ADR 0014](../adr/0014-learning-event-contract.md)) |

The stack's own API and worker were stopped so that no other worker took jobs from the queue, and
only the measurement API and worker ran. The measurement uses the following two scripts in
`scripts/measurement/`.

| Script | What it does |
| --- | --- |
| `learning-event-load.js` | Sends the requests and checks that every answer is `202 Accepted` |
| `watch-learning-event-queue.mjs` | Records the waiting, running and stored jobs every second |

## Load and results

Each load ran for 30 seconds. p95 is the 95th percentile, and the largest backlog is the largest
number of events waiting in the queue at once.

| Load | Requests | Response time (median / p95) | Largest backlog (events) | Stored (events) |
| --- | ---: | ---: | ---: | ---: |
| 100 requests a second (1,000 events) | 3,001, all 202 | 1.59 ms / 2.66 ms | 12 | 30,010 |
| 300 requests a second (3,000 events) | 9,001, all 202 | 1.18 ms / 1.99 ms | 32,519 | 90,010 |

- **1,000 events a second**: the worker stored the events as they came, and the backlog stayed at 12
  events or fewer.
- **3,000 events a second**: the worker stored only about 2,000 events a second, so the backlog grew
  by about 1,000 events a second for 30 seconds. The queue emptied about 14 seconds after the load
  stopped.
- **Both loads**: no event failed. The API only adds the events to the queue, so the response time
  did not grow with the backlog.

## Repeating the measurement

Run the commands at the repository root after `npm ci`, while the stack of
[Build and run](../../README.md#build-and-run) is running.

1. Create the PostgreSQL measurement database with `prepare-database.sh`, as in
   [Repeating the measurement](at-risk-query.md#repeating-the-measurement) of At-risk learner query
   measurement.
2. Stop the stack's API and worker, and start an API and a worker connected to the measurement
   databases.

   ```bash
   docker compose stop api worker
   postgres_password="$(sed -n 's/^POSTGRES_PASSWORD=//p' .env)"
   mongodb_password="$(sed -n 's/^MONGODB_PASSWORD=//p' .env)"
   docker compose run -d --no-deps --name measurement-worker \
     -e DATABASE_URL="postgres://app:${postgres_password}@postgres:5432/learning_early_warning_measurement" \
     -e MONGODB_URL="mongodb://app:${mongodb_password}@mongodb:27017/learning_early_warning_measurement?authSource=admin" \
     worker
   docker compose run -d --no-deps --name measurement-api \
     -e DATABASE_URL="postgres://app:${postgres_password}@postgres:5432/learning_early_warning_measurement" \
     api
   ```

3. Run k6 while recording the queue in the background. The last command prints the largest backlog
   and the pace of the worker.

   ```bash
   node scripts/measurement/watch-learning-event-queue.mjs > queue.csv &
   docker run --rm --network "$(basename "$PWD")_default" -v "$PWD/scripts:/scripts:ro" grafana/k6:2.4.0 \
     run -e REQUEST_RATE=300 /scripts/measurement/learning-event-load.js
   wait
   tail -2 queue.csv
   ```

4. Remove the measurement containers and start the stack's API and worker again.

   ```bash
   docker rm -f measurement-api measurement-worker
   docker compose start api worker
   ```

`learning-event-load.js` reads the load from the following environment variables.

| Variable | Default | Description |
| --- | --- | --- |
| `REQUEST_RATE` | 100 | Requests a second |
| `EVENTS_PER_REQUEST` | 10 | Events in each request (at most 100) |
| `DURATION` | `30s` | How long requests are sent |

## Scope of the measurement

- The values come from one PC, with the API, the worker, Redis, MongoDB and k6 sharing its CPUs.
- They show how the queue absorbs a load above the pace of one worker.
- They are not the capacity of a deployed environment.
- Only new events were sent, so duplicate events and failed stores were not measured.
