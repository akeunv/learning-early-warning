# API, worker and model service

English | [한국어](README.ko.md)

This document is for an engineer who runs the API on a PC, calls its endpoints or changes its code.
The code in `services/api` builds one image, which runs as the containers of the API
(`src/main.ts`), the worker (`src/worker.ts`) and the model service (`src/model-service.ts`), and as
the `migrate` container, which applies the migrations and exits. To start the whole docker compose
stack, see [Build and run](../../README.md#build-and-run) in the root README; the reasons behind the
design are in the ADRs that each section links to.

## Running

### The API on the PC

For development, the API can run on the PC against the PostgreSQL and Redis of the stack, which
stays up. It needs Node.js 26, the version in `.nvmrc`, and Docker Compose v2, and every command in
this document runs at the repository root. In `services/api/.env`, which the second command creates,
replace the password `change-me` in `DATABASE_URL` and `REDIS_URL` with the values of
`POSTGRES_PASSWORD` and `REDIS_PASSWORD` in the root `.env` before the last command.

```bash
npm ci                                          # install the dependencies of every workspace from the lock file
cp services/api/.env.example services/api/.env  # copy the settings example to services/api/.env
docker compose stop api                         # stop the stack's API container to free port 3000
npm run start:dev --workspace services/api      # start the API, and rebuild and restart it when the code in src changes
```

When the API is up, `curl -i http://127.0.0.1:3000/health/ready` returns 200. When you are done,
stop the API on the PC with Ctrl+C and start the stack's API container again with
`docker compose start api`. Once the container is up, the same `curl` returns 200 again.

### Model service

To start the model service with the docker compose profile `model`, set a model version such as
`2026-12-10.1` in `RISK_MODEL_VERSION` in the root `.env`, and put the trained model at
`data/models/risk/<model version>/model.json` under the repository root (see
[Risk model training](../../README.md#risk-model-training) in the root README). The example below
uses the course run C101 2026J of the seed data; the stack does not add the seed data by itself, so
add it first with `docker compose run --rm migrate node dist/cli/seed.js`. A prediction needs the
aggregation of the day before the cutoff date, so with the seed data, which has no learning events,
the second command aggregates that day with no activity. The cutoff date 2026-11-12 is day 42 of
C101 2026J, which started on 2026-10-01, and lies in the range that the model service predicts
(day 7 to day 70, [ADR 0022](../../docs/adr/0022-prediction-runs.md)).

```bash
docker compose --profile model up --build --detach --wait model          # start the model service
docker compose exec worker node dist/cli/aggregate.js --date 2026-11-11  # aggregate the day before the cutoff date
curl -s http://127.0.0.1:3000/course-runs                                # find the `id` of C101 2026J
curl -X POST http://127.0.0.1:3001/prediction-runs \
  -H 'content-type: application/json' \
  -d '{"courseRunId": "<ID of C101 2026J>", "asOfDate": "2026-11-12"}'   # predict day 42 of C101 2026J
```

The first command waits until the model service passes its health check; the model service is at
`127.0.0.1:3001`. The second command logs the same `Aggregated` line as in
[Worker commands](#worker-commands), and with only the seed data every `<n>` is 0. The last command
creates one prediction run, and its response is in
[Model service endpoints](#model-service-endpoints). In the stack, `OBJECT_STORAGE_DIR` is `/data`,
and the repository's `data/models` folder is mounted read-only at `/data/models`.

### Worker commands

The following commands run in the stack's worker container, and the commands of `dist/cli/` and the
worker log JSON lines that hold the message. The worker's jobs are described in
[Learning event ingestion](../../README.md#learning-event-ingestion),
[Nightly aggregation](../../README.md#nightly-aggregation) and
[Weekly summary](../../README.md#weekly-summary) in the root README.

```bash
docker compose exec worker node dist/cli/retry-failed-events.js              # move the failed events back to the queue
# Moved <n> failed learning events back to the queue.

docker compose exec worker node dist/cli/aggregate.js --date 2026-03-01      # aggregate the UTC day 2026-03-01 again
# Aggregated <date>: <n> events read, <n> rows written, <n> events skipped.

docker compose exec worker node dist/cli/summarize.js --prediction-run <ID>  # add the weekly summary job of one prediction run again
# Added the weekly summary job of prediction run <ID>. (When it is already queued: The weekly summary job of prediction run <ID> is still in the queue.)
```

The worker writes weekly summaries only when `ANTHROPIC_API_KEY` is in the root `.env`. Without the
key, it starts with the weekly summary jobs left in the queue and logs
`Worker started; weekly summaries are off without ANTHROPIC_API_KEY.`. After you set the key and
recreate the container with `docker compose up --detach worker`, the worker writes the line
`Prediction run <ID>: <n> written, <n> already written, <n> refused, <n> malformed.` to
`docker compose logs worker` for each job, and this `<ID>` is the prediction run record ID that the
third command takes. Each summary is one paid API call, and a job that is added again writes only
the summaries still missing.

### Seed data

The seed command adds synthetic courses, learners, enrollments and submissions. `--learners` sets
the number of learners (2,000 by default) and `--seed` the random seed (1 by default), and the same
random seed always gives the same rows. When learners already exist, the command leaves the database
unchanged; with `--reset`, it first empties the domain tables together with the tables of the
aggregation (`daily_activity`, `aggregation_run`), the predictions (`prediction_run`,
`risk_prediction`) and the weekly summaries (`weekly_summary`).

```bash
docker compose run --rm migrate node dist/cli/seed.js --reset --learners 5000 --seed 7  # empty the data and create 5,000 learners from the random seed 7
# Inserted <n> learners, <n> enrollments and <n> submissions.
# When learners already exist and --reset is not given: Skipped: the database already has learners. Use --reset to replace them.
```

### When something goes wrong

| Symptom | What to check |
| --- | --- |
| A process stops at start-up with a message such as `DATABASE_URL is required.` | The setting that the message names, in the [Settings](#settings) table |
| `GET /health/ready` returns 503 | Whether PostgreSQL and Redis are running, and whether their URLs and passwords match the root `.env` |
| The model service logs `The model service did not start:` and stops | The rest of the message. If it names a setting, the [Settings](#settings) table; otherwise, whether `models/risk/<RISK_MODEL_VERSION>/model.json` exists in the object store |
| The model service logs `The weekly summary job of prediction run <ID> was not queued:` | Whether Redis is running; then add the job again with `summarize.js` in [Worker commands](#worker-commands) |

## Settings

Each process reads its settings from environment variables and from the `.env` file in the folder
where it runs, and when a setting is in both, it uses the environment variable. An empty environment
variable counts as not set, so the value in `.env` or the default applies. Each process checks its
settings at start-up and stops with a message when a value is invalid.

| Setting | Read by | Default | Value |
| --- | --- | --- | --- |
| `PORT` | API, model service | API `3000`, model service `3001` | The port that the process listens on, an integer from 1 to 65535 |
| `DATABASE_URL` | All three | None, required | A `postgres://` or `postgresql://` connection URL |
| `REDIS_URL` | All three | None, required | A `redis://` or `rediss://` connection URL. The model service uses it to add the weekly summary jobs |
| `MONGODB_URL` | Worker | None, required | A `mongodb://` or `mongodb+srv://` connection URL |
| `ANTHROPIC_API_KEY` | Worker | None | The Anthropic API key. Without it, the worker writes no summary |
| `WEEKLY_SUMMARY_MODEL` | Worker | `claude-haiku-5-5` | The model that writes the summaries |
| `WEEKLY_SUMMARY_MAX_LEARNERS` | Worker | `50` | The worker writes at most this many summaries per prediction run. An integer from 1 to 200 |
| `OBJECT_STORAGE_DIR` | Model service | None, required | The object store folder that holds `models/risk/<model version>/model.json` |
| `RISK_MODEL_VERSION` | Model service | None, required | The model version to load, such as `2026-12-10.1` |

## Endpoints

In the stack, the API takes requests on `127.0.0.1:3000`, and request bodies are JSON. The API and
the model service answer every error with `application/problem+json` holding `type`, `title`,
`status`, `detail` and `instance` ([ADR 0005](../../docs/adr/0005-api-error-responses.md)). An ID in
the path that is not a UUID gets 400. A body or query that fails the check also gets 400, and then
`errors` holds `field` and `messages` for each field.

### Learner API

The learner API names the learner in the path. It answers 404 for an unknown learner, course run or
assessment.

| Endpoint | Result | Other errors |
| --- | --- | --- |
| `GET /course-runs` | The course runs: `id`, the course code `courseCode`, the course run code `code`, `startDate`, `lengthDays` | |
| `POST /learners/{learnerId}/enrollments` | Enrolls the learner in the course run `courseRunId` of the body and returns the enrollment: `id`, `courseRunId`, `registeredAt`, `unregisteredAt` | 409 when already enrolled |
| `GET /learners/{learnerId}/enrollments` | The learner's enrollments, with the same fields | |
| `GET /learners/{learnerId}/course-runs/{courseRunId}/materials` | The materials of the course run: `id`, `activityType`, `title` | 403 when not enrolled |
| `POST /learners/{learnerId}/submissions` | Records the learner's submission of the assessment `assessmentId` of the body and returns it: `id`, `assessmentId`, `submittedAt`, `score` | 403 when not enrolled, 409 when already submitted |
| `GET /learners/{learnerId}/course-runs/{courseRunId}/progress` | Each assessment with its due time and submission, and the next one due: `courseRunId`, `assessmentCount`, `submittedCount`, `nextDue` (`assessmentId`, `dueAt`), `assessments` (each with `id`, `assessmentType`, `dueAt`, `weight`, `submittedAt`, `score`) | 403 when not enrolled |

```bash
curl -s http://127.0.0.1:3000/course-runs
# [{"id":"07fb54b8-dd18-40de-8bca-381826688a49","courseCode":"C101","code":"2026B","startDate":"2026-02-01","lengthDays":267}, ...]
```

### Learning events

A client sends learning events to `POST /learning-events` as `{ "events": [...] }`, with 1 to 100
events in one request. Each event follows the JSON Schema `contracts/learning-event/v1.schema.json`
([ADR 0014](../../docs/adr/0014-learning-event-contract.md)), and
`contracts/learning-event/examples/` holds valid and invalid examples.

```bash
curl -X POST http://127.0.0.1:3000/learning-events -H 'content-type: application/json' \
  -d "{\"events\": [$(cat contracts/learning-event/examples/valid/utc-time.json)]}"
# {"accepted":1}
```

When every event passes the check, the API puts the events on the queue
([ADR 0011](../../docs/adr/0011-learning-event-queue.md)) and answers 202 with the number of events
in `accepted`. When an event fails the check, the API answers 400 with the failed field, such as
`events.1.occurredAt`, and queues no event of the request. When Redis does not answer, the API
answers 503, and the client sends the whole request again with the same event IDs
([ADR 0012](../../docs/adr/0012-learning-event-idempotency.md)).

### Tutor's at-risk learner list

`GET /course-runs/{courseRunId}/at-risk-learners` returns the at-risk learners of the latest
prediction run whose risk score is at least `minRiskScore` (0.5 by default), highest first, at most
`limit` of them (50 by default, up to 200), each with the risk score, risk reasons and weekly
summary ([ADR 0026](../../docs/adr/0026-at-risk-learner-api.md)). For a course run with no
prediction yet, the list is empty and `asOfDate` and `modelVersion` are `null`; for an unknown
course run, it answers 404. The following response came from the local docker compose stack after a
prediction of C105 2026J at the cutoff date 2026-11-19 and after the worker wrote the summaries. The
course run ID is the `id` from `GET /course-runs`.

```bash
curl "http://127.0.0.1:3000/course-runs/<course run ID>/at-risk-learners?limit=1"
```

```json
{
  "courseRunId": "996f3425-f0a5-4b99-9728-27f445037e53",
  "asOfDate": "2026-11-19",
  "modelVersion": "2026-12-10.1",
  "learners": [
    {
      "learnerId": "0aaee7f7-99d5-4e5e-b453-c56b51fef540",
      "enrollmentId": "cbe502df-7a9f-4da2-ae0a-158040e4b819",
      "riskScore": 0.7312187423077728,
      "riskReasons": [
        { "feature": "active_day_count", "value": 1 },
        { "feature": "click_count_last_7_days", "value": 0 }
      ],
      "weeklySummary": {
        "text": "The learner's risk is driven first by days with activity, which is 1, and second by clicks in the last seven days, which is 0. Across 49 days since the course start there have been 3 clicks in total, and the last activity was 13 days ago.",
        "generatedBy": "llm",
        "model": "claude-haiku-5-5",
        "generatedAt": "2026-12-13T04:03:58.031Z"
      }
    }
  ]
}
```

In `weeklySummary`, `text` is the summary, `model` is the model that the LLM provider named in its
response, `generatedAt` is the time when the worker stored the summary, and `llm` in `generatedBy`
marks the text as written by an LLM. `weeklySummary` is `null` until the worker writes the summary
of that prediction, and it stays `null` when the risk score is below 0.5 (even with a lower
`minRiskScore`), when `ANTHROPIC_API_KEY` is not set, when the LLM provider's response was refused
(`refused`) or malformed (`malformed`), or when the learner is not among the first
`WEEKLY_SUMMARY_MAX_LEARNERS` learners counted from the highest risk score.

### Model service endpoints

| Endpoint | Result | Errors |
| --- | --- | --- |
| `POST /prediction-runs` | Predicts the course run `courseRunId` of the body at the cutoff date `asOfDate` and answers 200 with `courseRunId`, `asOfDate`, `daysSinceStart`, `modelVersion`, the learner count `learnerCount` and the number of new predictions `newPredictionCount`. When the same request is sent again, a new run record and a new weekly summary job are created, but the existing predictions and summaries are not made again, so `newPredictionCount` is 0 and no LLM call is made | 404 for an unknown course run, 422 for a cutoff date outside day 7 to day 70 or later than today (UTC), 409 when the aggregation of the day before the cutoff date has not succeeded |
| `GET /metrics` | Metrics in the Prometheus text format. The run count `risk_prediction_runs_total` and the duration `risk_prediction_run_duration_seconds` count by model version and outcome, failed runs included, and `risk_predictions_total` is the number of predictions that prediction runs added | |

The following response came from the first send of the last command in the
[Model service](#model-service) section.

```json
{"courseRunId":"4fe8dca2-ab3c-424e-b443-eef728541309","asOfDate":"2026-11-12","daysSinceStart":42,"modelVersion":"2026-12-10.1","learnerCount":166,"newPredictionCount":166}
```

### Health checks

The API and the model service answer `GET /health/live` with 200 and `{"status":"ok"}` while the
process runs. `GET /health/ready` returns the same 200 response when PostgreSQL answers a query, and
on the API also when Redis answers a command; otherwise it returns 503. The stack uses
`GET /health/ready` as the health check of the API and of the model service. To check the model
service yourself, run `curl -s http://127.0.0.1:3001/health/ready`.

### Operator API

The endpoints of the operator API are in [Operator API](../../README.md#operator-api) in the root
README, and the design is in [ADR 0030](../../docs/adr/0030-operator-api.md).

## Code and tests

| Folder under `src/` | Code |
| --- | --- |
| `learners`, `course-runs` | The learner API |
| `learning-events` | The learning event API, its contract check, the queue and the worker's event store |
| `aggregation` | The nightly aggregation |
| `at-risk-learners` | The tutor's at-risk learner list |
| `model-service` | The model service's model loading, prediction runs, metrics, health checks and `GET /operator/model` |
| `weekly-summaries` | The weekly summary job, its contract check and the summary writer |
| `operator`, `health` | The API's `GET /operator/ingestion` and `GET /operator/prediction-runs`, and the health checks |
| `common`, `config`, `database` | Error responses, settings and the PostgreSQL schema |
| `cli`, `seed` | The commands under `dist/cli/` and the seed data |

The database migrations are in `drizzle/`. To run the tests after a change, see
[Tests and CI](../../README.md#tests-and-ci) in the root README.
