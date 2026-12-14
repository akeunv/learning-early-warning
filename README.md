# Learning Early Warning

English | [한국어](README.ko.md)

Learning Early Warning is a backend service that helps tutors of online courses notice early which
learners may need help. The service is under development: at this stage the API serves the learner
endpoints and health checks and takes learning events, a worker stores the events and counts them
each night, and a training command trains the risk model on a public dataset. Each section below is
written when the part it describes is built.

This is a personal project for education and portfolio purposes; the learners and activity inside
the service are synthetic data.

## Demo

The recording below runs the service from learning event ingestion to the tutor's list on the local
docker compose stack. The input is two weeks of synthetic learning events for the course run C105
2026J. Commands run in the upper pane of the screen, and the worker's log appears in the lower pane.
The comments `# 1.` to `# 5.` in the upper pane are the numbers of the steps listed below. The wait
of about 70 seconds while the worker writes the weekly summaries is cut.

![A terminal recording: a client sends learning events, each day is aggregated, a prediction run follows and the worker writes the weekly summaries, and the tutor's list and the operator API show the results](docs/demo/end-to-end.gif)

1. **Learning event ingestion**: The client sends 5,309 events from 2026-11-05 to 2026-11-18 to
   `POST /learning-events`, up to 100 events at a time in 54 requests. The API puts the events on a
   queue, and the worker stores them in MongoDB ([ADR 0011](docs/adr/0011-learning-event-queue.md)).
   The operator API then shows that no job is left in the queue.
2. **Nightly aggregation**: The aggregation command, which runs each night, runs once for each of
   the 14 days and records each day's activity in `daily_activity`
   ([ADR 0015](docs/adr/0015-nightly-aggregation.md)).
3. **Prediction and weekly summaries**: The model service runs a prediction for the course run at
   the cutoff date 2026-11-19, day 49 of the course run, and adds a weekly summary job to the queue.
   The worker then writes the summaries, as described in [Weekly summary](#weekly-summary).
4. **Tutor's list**: The first two learners on the tutor's at-risk learner list show their risk
   score, risk reasons and weekly summary.
5. **Operator API**: The operator API shows the prediction run that has just finished, as described
   in [Operator API](#operator-api).

## Architecture

## Components

### Risk model training

The risk model gives each learner a risk score between 0 and 1: the higher the score, the more
likely the learner is to withdraw from or fail a course run. The training command `early-warning-ml`
in `ml/` prepares the data and trains this model. It is a Python program that runs on a PC when the
data is to be prepared or a model trained, separately from the service's docker compose stack.

The command stores its files in an object store, such as a local folder. By default the object store
is the `data` folder at the repository root, which git ignores. The setting `OBJECT_STORAGE_DIR`, in
the environment or in `.env` at the repository root, names another folder; a relative folder is
relative to the repository root.

```bash
uv run --directory ml early-warning-ml ingest --source oulad
uv run --directory ml early-warning-ml train --model-version 2026-12-10.1
```

The `ingest` command downloads the Open University Learning Analytics Dataset (OULAD) zip, stores
the zip under the name of its SHA-256 hash, and records the URL, the hash, the size and the download
time in the manifest file `raw/oulad/manifest.json`. It then converts each of the seven tables in
the zip to a Parquet file ([ADR 0018](docs/adr/0018-oulad-ingestion.md)). When the hash of the
stored zip equals the hash in the manifest and every Parquet file exists, a second run downloads and
converts nothing.

The `train` command trains the risk model in the following steps. The details are in
[ADR 0019](docs/adr/0019-risk-model-training.md).

1. **Build the training examples**: The command builds one training example for each learner at each
   weekly snapshot day, the days 7, 14, and so on up to 70 after the start of a course run.
   - Five features: the snapshot day itself, and four values computed from the learner's clicks
     before the snapshot day
   - Outcome: whether the learner withdrew from or failed the course run
2. **Train and evaluate**: The command fits a logistic regression from scikit-learn on the examples
   of the course runs that started in February 2013, October 2013 and February 2014 (2013B, 2013J,
   2014B), and evaluates it on the examples of the course runs that started in October 2014 (2014J).
3. **Save**: The command writes the model file `model.json` and the evaluation results
   `metrics.json` to `models/risk/<model version>/` in the object store. When that model version
   already exists, the command overwrites nothing and stops with an error.

The model file holds, for each feature, its transform, mean, standard deviation and coefficient, and
the intercept. The file's format is a contract between training and any program that computes scores
from the file. The contract is in `contracts/risk-model/`
([ADR 0020](docs/adr/0020-risk-model-contract.md)) and holds the following files:

- The JSON Schema of the model file
- Valid and invalid example model files
- Example inputs with their expected scores

The training tests check that the scores computed from the model file equal the scores of the fitted
scikit-learn model.

### Model service

The model service computes risk scores with a trained model file and records them in PostgreSQL. It
is a separate process that runs from the API image, like the worker
([ADR 0021](docs/adr/0021-model-service-process.md)). At start-up it reads the model version named
by the setting `RISK_MODEL_VERSION` from the object store and checks the file against the contract
in `contracts/risk-model/`. When the file is missing or does not match, the service stops with an
error ([ADR 0024](docs/adr/0024-model-loading-and-rollback.md)). To roll back a model, restart the
service with the earlier model version and run the prediction again.

A prediction run covers one course run at one cutoff date, from day 7 to day 70 of the course run
([ADR 0022](docs/adr/0022-prediction-runs.md)). The service picks the learners enrolled on the
cutoff date and computes the five features of the training step from the activity in
`daily_activity` before that date, in one SQL query. For each learner it records in
`risk_prediction` the risk score and the risk reasons: up to two features that raised the score the
most, with their values ([ADR 0023](docs/adr/0023-risk-predictions-and-reasons.md)). Recorded
predictions are never changed, so running the same date with the same model version again adds no
prediction. Each successful run adds one row to `prediction_run`. The service refuses a cutoff date
after today, and a cutoff date whose day before has no successful nightly aggregation.

The tutor's at-risk learner list is served by the API. It reads the recorded predictions of the
latest prediction run of a course run, and needs no model file
([ADR 0026](docs/adr/0026-at-risk-learner-api.md)). The model service counts its prediction runs
and predictions at `GET /metrics` in the Prometheus text format
([ADR 0025](docs/adr/0025-model-service-metrics.md)).

### Weekly summary

Learners on the tutor's list come with a summary of one or two sentences that an LLM wrote. The
LLM writes it from the recorded values of one risk prediction, and the tutor reads the reasons for
the risk score in these sentences.

- **Separate from the prediction**: when a prediction run succeeds, the model service adds one job
  to the BullMQ queue `weekly-summary`, and the worker writes the summaries
  ([ADR 0032](docs/adr/0032-weekly-summary-job.md)). When the LLM provider is slow or does not
  answer, only the summaries are late or missing, and the predictions and the tutor's list are not
  affected. When Redis does not answer, the prediction run still succeeds and only a warning is
  logged.
- **Retries and a cost cap**: for each call, the SDK sets a time limit of 30 seconds and retries
  twice; for each job, BullMQ runs the job twice more, 30 and 60 seconds apart. A job that runs
  again skips the predictions that already have a summary, so no summary is paid for twice. The
  summaries cover the learners whose risk score is at least 0.5 (the default threshold of the
  tutor's list), highest first, up to `WEEKLY_SUMMARY_MAX_LEARNERS` (50 by default) per run.
- **A replaceable provider**: the implementation that calls the Messages API through the Anthropic
  TypeScript SDK is kept behind the interface `WeeklySummaryWriter`. The default model is Claude
  Haiku 5.5 ([ADR 0031](docs/adr/0031-weekly-summary-writer.md)).
- **Minimal personal data**: a request carries no learner ID or name. It sends only the five feature
  values, one of which is the number of days since the course run started, the risk score and the
  risk reasons.
- **Checked and traceable output**: the prompt and the JSON Schemas of the input and the output are
  in the versioned summary contract `contracts/weekly-summary/`
  ([ADR 0033](docs/adr/0033-weekly-summary-contract.md)). Only a response that passes the output
  schema is stored. A refused response or one that fails the check is not retried, because a second
  call is likely to end the same way, and that learner appears on the list without a summary. Each
  summary is stored in the `weekly_summary` table with the model name and the contract version, and
  the tutor's list marks the `weeklySummary` field as text that an LLM wrote
  ([ADR 0034](docs/adr/0034-weekly-summary-storage.md)).

In a run on the local stack with the synthetic data on 2026-12-13, the job wrote 50 summaries in
about 72 seconds, with 48,750 input tokens and 4,138 output tokens.

The API key `ANTHROPIC_API_KEY` stays in the local `.env` file only. Delivering the key to the
runtime layer on AWS would need a secret store and permissions that do not exist there now, so the
deployment on AWS runs without summaries.

## Design decisions

The design decisions are recorded as architecture decision records (ADRs) in `docs/adr/`.

- [ADR 0001: Repository layout and toolchain](docs/adr/0001-repository-layout-and-toolchain.md)
- [ADR 0002: PostgreSQL access library for the API - Drizzle ORM](docs/adr/0002-data-access-library.md)
- [ADR 0003: PostgreSQL schema migrations - a separate command before the API starts](docs/adr/0003-schema-migrations.md)
- [ADR 0004: PostgreSQL primary keys and indexes - UUIDv7 keys and foreign key indexes](docs/adr/0004-primary-keys-and-indexes.md)
- [ADR 0005: API error responses - RFC 9457 Problem Details](docs/adr/0005-api-error-responses.md)
- [ADR 0006: API container image - a minimal Debian slim image run without privileges](docs/adr/0006-api-container-image.md)
- [ADR 0007: API container image scan - Trivy on an exported image before merging](docs/adr/0007-api-image-scan.md)
- [ADR 0008: Terraform state - an S3 bucket that the foundation layer creates, started from local state](docs/adr/0008-terraform-state-storage.md)
- [ADR 0009: CI image publishing - a GitHub OIDC role that trusts the main branch only](docs/adr/0009-ci-image-publishing.md)
- [ADR 0010: Runtime layer - one EC2 instance in the default VPC, reached through Session Manager only](docs/adr/0010-runtime-host-and-access.md)
- [ADR 0011: Learning event ingestion - a BullMQ queue between the API and MongoDB](docs/adr/0011-learning-event-queue.md)
- [ADR 0012: Learning event ingestion - idempotency by the client's event ID](docs/adr/0012-learning-event-idempotency.md)
- [ADR 0013: Learning event ingestion - five attempts with backoff, then the failed set](docs/adr/0013-learning-event-retries.md)
- [ADR 0014: Learning event contract - a JSON Schema file checked with Ajv](docs/adr/0014-learning-event-contract.md)
- [ADR 0015: Nightly aggregation - recompute one UTC day and replace it in one transaction](docs/adr/0015-nightly-aggregation.md)
- [ADR 0016: Worker process - the API image run as a separate process](docs/adr/0016-worker-process.md)
- [ADR 0017: Machine learning (ML) development toolchain - Python 3.14 with uv and a lock file](docs/adr/0017-ml-toolchain.md)
- [ADR 0018: OULAD ingestion - the raw zip named by its hash, and one Parquet file per table](docs/adr/0018-oulad-ingestion.md)
- [ADR 0019: Risk model training - weekly snapshots, with withdrawal or failure as the outcome](docs/adr/0019-risk-model-training.md)
- [ADR 0020: Risk model contract - a JSON file of coefficients, checked with a JSON Schema](docs/adr/0020-risk-model-contract.md)
- [ADR 0021: Model service - a separate process from the API image](docs/adr/0021-model-service-process.md)
- [ADR 0022: Prediction runs - one course run at a cutoff date, from day 7 to day 70](docs/adr/0022-prediction-runs.md)
- [ADR 0023: Risk prediction records - each learner's risk score and risk reasons](docs/adr/0023-risk-predictions-and-reasons.md)
- [ADR 0024: Model loading and rollback - the version chosen by a setting, checked at start](docs/adr/0024-model-loading-and-rollback.md)
- [ADR 0025: Model service metrics - the Prometheus text format at /metrics](docs/adr/0025-model-service-metrics.md)
- [ADR 0026: At-risk learner API - the highest risk scores of the latest prediction run](docs/adr/0026-at-risk-learner-api.md)
- [ADR 0027: At-risk learner query - a composite index in list order and a latest-run index](docs/adr/0027-at-risk-learner-query-index.md)
- [ADR 0028: Data layer - an EBS volume kept when the runtime layer is deleted](docs/adr/0028-data-volume.md)
- [ADR 0029: Runtime layer - the model file delivered in the user data](docs/adr/0029-model-file-delivery.md)
- [ADR 0030: Operator API - read-only status endpoints](docs/adr/0030-operator-api.md)
- [ADR 0031: Weekly summary writer - the Anthropic API through its SDK, behind an interface](docs/adr/0031-weekly-summary-writer.md)
- [ADR 0032: Weekly summary job - one queued job per prediction run, run by the worker](docs/adr/0032-weekly-summary-job.md)
- [ADR 0033: Weekly summary contract - prompt and formats as files, the response checked before storage](docs/adr/0033-weekly-summary-contract.md)
- [ADR 0034: Weekly summary storage - a table keyed by risk prediction, shown in the tutor list](docs/adr/0034-weekly-summary-storage.md)

## Build and run

The service runs as a docker compose stack, which needs Docker. The stack starts PostgreSQL, Redis
and MongoDB, applies the database migrations with a one-off `migrate` service, and then starts the
API and the worker. The passwords of PostgreSQL, Redis and MongoDB come from `.env` in the
repository root, which git ignores. To start the stack and fill the database with synthetic data,
run the following commands in order from the repository root. After the first command copies
`.env.example` to `.env`, set passwords in `POSTGRES_PASSWORD`, `REDIS_PASSWORD` and
`MONGODB_PASSWORD` in `.env` before the next command.

```bash
cp .env.example .env                                   # copy .env.example to .env
docker compose up --build --detach --wait              # build the API image and start the stack
docker compose run --rm migrate node dist/cli/seed.js  # add synthetic courses and learners
```

The seed command creates 2,000 learners by default (`--learners`) from a random seed (`--seed`, 1
by default), and the same seed gives the same rows. The command leaves a database that already has
learners unchanged; `--reset` first empties the domain tables and the tables
of the nightly aggregation, `daily_activity` and `aggregation_run`.

The following commands check that the stack answers requests. The stack's API takes requests on
`127.0.0.1:3000`. Its PostgreSQL, Redis and MongoDB take connections on `127.0.0.1` at ports 5432,
6379 and 27017. The first command returns status 200 when the API is connected to PostgreSQL and
Redis, and the second returns the course runs that the seed
command added.

```bash
curl -i http://127.0.0.1:3000/health/ready  # check the API and its PostgreSQL and Redis connections
curl http://127.0.0.1:3000/course-runs      # list the synthetic course runs
```

For development, the API also runs directly on the PC against the PostgreSQL of the stack. The API
runs on Node.js 26, the version in `.nvmrc`, and the root `package.json` declares the TypeScript
parts as npm workspaces, so one `npm ci` at the repository root installs the dependencies of every
part. The API on the PC connects to PostgreSQL with `DATABASE_URL` and to Redis with `REDIS_URL`,
both from `services/api/.env`, so after the second command creates that file, replace the password
`change-me` in `DATABASE_URL` and `REDIS_URL` with the values of `POSTGRES_PASSWORD` and
`REDIS_PASSWORD` in the root `.env`. The API on the PC and the API of the stack both use port 3000,
so stop the stack's API container before you start the API on the PC.

```bash
npm ci                                            # install the dependencies from the lock file
cp services/api/.env.example services/api/.env    # copy the settings example to services/api/.env
docker compose stop api                           # stop the stack's API container
npm run start:dev --workspace services/api        # start the API and restart it when a file changes
```

The API reads its settings from environment variables and from a `.env` file in the folder where it
starts. When a setting is in both places, the API uses the environment variable. An empty
environment variable counts as not set, so the value in `.env` or the default applies instead. The
API checks the settings at start-up and stops with a message if a value is invalid.

| Setting | Default | Value |
| --- | --- | --- |
| `PORT` | `3000` | The port that the API listens on, an integer from 1 to 65535 |
| `DATABASE_URL` | None, required | A `postgres://` or `postgresql://` connection URL |
| `REDIS_URL` | None, required | A `redis://` or `rediss://` connection URL |

The worker reads its settings in the same way: from environment variables and from a `.env` file in
the folder where it starts, and it checks them at start-up. The worker does not listen on a port, so
it has no `PORT` setting. The last three settings are for the weekly summaries; without
`ANTHROPIC_API_KEY`, the worker writes no summary.

| Setting | Default | Value |
| --- | --- | --- |
| `DATABASE_URL` | None, required | A `postgres://` or `postgresql://` connection URL |
| `REDIS_URL` | None, required | A `redis://` or `rediss://` connection URL |
| `MONGODB_URL` | None, required | A `mongodb://` or `mongodb+srv://` connection URL |
| `ANTHROPIC_API_KEY` | None | The Anthropic API key. Each summary is a paid API call |
| `WEEKLY_SUMMARY_MODEL` | `claude-haiku-5-5` | The model that writes the summaries |
| `WEEKLY_SUMMARY_MAX_LEARNERS` | `50` | The most summaries per prediction run, an integer from 1 to 200 |

The learner API names the learner in the path. Request bodies are JSON, and every error is returned
as `application/problem+json` ([ADR 0005](docs/adr/0005-api-error-responses.md)).

| Endpoint | Result |
| --- | --- |
| `GET /course-runs` | The course runs, with their course code |
| `POST /learners/{learnerId}/enrollments` | Enrolls the learner in the course run `courseRunId` |
| `GET /learners/{learnerId}/enrollments` | The learner's enrollments |
| `GET /learners/{learnerId}/course-runs/{courseRunId}/materials` | The materials of a course run that the learner is enrolled in |
| `POST /learners/{learnerId}/submissions` | Records the learner's submission of the assessment `assessmentId` |
| `GET /learners/{learnerId}/course-runs/{courseRunId}/progress` | Each assessment with its due time and submission, and the next one due |

A client sends learning events to `POST /learning-events` as `{ "events": [...] }`, with 1 to 100
events in one request. Each event follows the JSON Schema `contracts/learning-event/v1.schema.json`,
and `contracts/learning-event/examples/` holds valid and invalid example events. When every event
passes the check, the API puts one job per event on a BullMQ queue in Redis and answers
`202 Accepted` with the number of events. When an event fails the check, the API answers
`400 Bad Request` with the fields that failed the check, such as `events.1.occurredAt`, and queues
no event of the request. When Redis does not answer, the API answers `503 Service Unavailable`, and
the client sends the whole request again; the event ID keeps an event from being stored twice
([ADR 0011](docs/adr/0011-learning-event-queue.md),
[ADR 0012](docs/adr/0012-learning-event-idempotency.md),
[ADR 0014](docs/adr/0014-learning-event-contract.md)).

The worker is a separate process that runs from the API image
([ADR 0016](docs/adr/0016-worker-process.md)). The worker takes the jobs and stores each event in
MongoDB, with the event ID as the document ID. When MongoDB fails, the worker tries the event again,
up to five attempts with a delay that doubles each time, and an event that fails every attempt stays
in the queue's failed set ([ADR 0013](docs/adr/0013-learning-event-retries.md)). Every night at
02:00 UTC, the worker counts the events of the UTC day before per learner and material, and replaces
that day's rows in the PostgreSQL table `daily_activity`. The count skips events whose learner or
material is not in PostgreSQL, and each run writes a row with its counts to `aggregation_run`
([ADR 0015](docs/adr/0015-nightly-aggregation.md)). The following commands, run in the stack's
worker container, move the failed events back to the queue and count one UTC day again.

```bash
docker compose exec worker node dist/cli/retry-failed-events.js          # move the failed events back to the queue
docker compose exec worker node dist/cli/aggregate.js --date 2026-03-01  # count the UTC day 2026-03-01 again
```

The API also serves two health check endpoints. `GET /health/live` returns status 200 while the
process runs. `GET /health/ready` returns status 200 when PostgreSQL answers a query and Redis
answers a command, and status 503 when either does not; the docker compose stack uses this endpoint
as the API's health check.

The model service starts only with the docker compose profile `model`, and it needs a trained model
in the `data` folder at the repository root (see [Risk model training](#risk-model-training)). Set
the model version, such as `2026-12-10.1`, in `RISK_MODEL_VERSION` in `.env`, and then start the
service. It takes requests on `127.0.0.1:3001`. A prediction needs the nightly aggregation of the
day before the cutoff date; the synthetic data has no learning events, so the second command
aggregates that day, with no activity, by hand.

```bash
docker compose --profile model up --build --detach --wait model         # start the model service
docker compose exec worker node dist/cli/aggregate.js --date 2026-11-11  # aggregate the day before the cutoff date
curl -X POST http://127.0.0.1:3001/prediction-runs \
  -H 'content-type: application/json' \
  -d '{"courseRunId": "<ID of course run 2026J>", "asOfDate": "2026-11-12"}'  # predict day 42 of 2026J
```

The model service reads its settings in the same way as the API, and it stops at start-up when a
value is invalid or the model file cannot be loaded. In the docker compose stack,
`OBJECT_STORAGE_DIR` is `/data`, where the repository's `data/models` folder is mounted read-only.

| Setting | Default | Value |
| --- | --- | --- |
| `PORT` | `3001` | The port that the model service listens on, an integer from 1 to 65535 |
| `DATABASE_URL` | None, required | A `postgres://` or `postgresql://` connection URL |
| `REDIS_URL` | None, required | A `redis://` or `rediss://` connection URL, for the weekly summary jobs |
| `OBJECT_STORAGE_DIR` | None, required | The object store folder that holds `models/risk/<model version>/model.json` |
| `RISK_MODEL_VERSION` | None, required | The model version to load, such as `2026-12-10.1` |

| Model service endpoint | Result |
| --- | --- |
| `POST /prediction-runs` | Predicts the learners of the course run `courseRunId` at the cutoff date `asOfDate`, and returns the learner count and the number of new predictions |
| `GET /health/live` | Status 200 while the process runs |
| `GET /health/ready` | Status 200 when PostgreSQL answers a query, otherwise 503 |
| `GET /metrics` | The counts and durations of prediction runs, and the number of predictions, in the Prometheus text format |

`POST /prediction-runs` answers 404 for an unknown course run, 422 for a cutoff date outside day 7
to day 70 or after today, and 409 when the nightly aggregation of the day before the cutoff date has
not succeeded. The tutor's list is an endpoint of the API.

| API endpoint | Result |
| --- | --- |
| `GET /course-runs/{courseRunId}/at-risk-learners` | The learners of the latest prediction run whose risk score is at least `minRiskScore` (0.5 by default), highest first, at most `limit` of them (50 by default, up to 200), each with the risk score, risk reasons and weekly summary |

When the course run has no prediction yet, the list is empty and its `asOfDate` and `modelVersion`
are `null`. Each learner's `weeklySummary` is `null` until the worker has written a summary for
that prediction. A written summary has the following fields.

| Field | Value |
| --- | --- |
| `text` | The summary |
| `generatedBy` | `llm`, which marks the text as written by an LLM |
| `model` | The model that the provider named in its response |
| `generatedAt` | The time when the worker stored the summary |

When `ANTHROPIC_API_KEY` is set in `.env` before the stack starts, the worker writes the summaries
of each prediction run, and logs one line per job with the run record's ID and the number of
summaries written, already written, refused and malformed. A refused or malformed response leaves
that learner without a summary. The following command adds the job of a run again, and the job then
writes only the summaries still missing.

```bash
docker compose exec worker node dist/cli/summarize.js --prediction-run <run record ID>  # add the summary job of a run again
```

## Deployment on AWS

The Terraform code in `infra/aws/` deploys the docker compose stack to AWS, in the Sydney region
(`ap-southeast-2`). The code has three layers, and each layer keeps its own Terraform state.

- The foundation layer, in `infra/aws/foundation`, is created once and kept. It holds the S3 bucket
  for the Terraform state of all layers, the ECR repository for the API image, the IAM role that CI
  uses to push the API image of each `main` commit to ECR, and a monthly cost budget with email
  alerts ([ADR 0008](docs/adr/0008-terraform-state-storage.md),
  [ADR 0009](docs/adr/0009-ci-image-publishing.md)).
- The data layer, in `infra/aws/data`, is created once and kept. It holds one encrypted 10 GB EBS
  volume, the data volume, which keeps the PostgreSQL and MongoDB data, the database password file
  and the model files while the runtime layer does not exist
  ([ADR 0028](docs/adr/0028-data-volume.md)).
- The runtime layer, in `infra/aws/runtime`, is created to try or demonstrate the service and
  removed when that work is done. It holds one EC2 instance that runs the compose stack, the
  attachment of the data volume to the instance, the instance's security group with no inbound
  rule, and the instance's IAM role ([ADR 0010](docs/adr/0010-runtime-host-and-access.md)).

The commands in this section need Terraform 1.10 or later, the AWS CLI signed in to an account that
may create these resources, Docker, the Session Manager plugin for the AWS CLI, and the GitHub CLI.
The values that belong to one deployment, the budget alert email and the GitHub repository in
`terraform.tfvars` and the state bucket name in `backend.hcl`, are kept in files that git ignores.

The following commands copy the settings example of the foundation layer, and print the numeric ID
of the GitHub repository's owner and then the numeric ID of the GitHub repository. After the copy,
set these values in `terraform.tfvars`: `budget_alert_email` to the email that receives the budget
alerts, `github_repository` to the GitHub repository (owner/name) whose `main` branch publishes the
API image, and `github_repository_owner_id` and `github_repository_id` to the two printed IDs.

```bash
cd infra/aws/foundation
cp terraform.tfvars.example terraform.tfvars        # copy the settings example
gh api repos/<owner>/<name> --jq '.owner.id, .id'   # print the owner ID and the repository ID
```

The state bucket does not exist before the first apply of the foundation layer, so the first apply
keeps the state on the PC. The following commands write an override file that sets the local
backend, apply the foundation layer, and then remove the override file.

```bash
printf 'terraform {\n  backend "local" {}\n}\n' >backend_override.tf    # write an override file that sets the local backend
terraform init
terraform apply
rm backend_override.tf                                                  # remove the override file
```

The following commands move the state into the bucket. After the `cp`, set `bucket` in
`backend.hcl` to the `state_bucket_name` output of the apply, and then run the `terraform init`.

```bash
cp backend.hcl.example backend.hcl                          # copy the settings example
terraform init -backend-config=backend.hcl -migrate-state   # move the state into the bucket
```

Once the GitHub secret `AWS_ECR_PUSH_ROLE_ARN` holds the ARN of the role that the foundation layer
created, CI pushes the API image of each `main` commit to ECR, tagged with the full commit SHA.

```bash
gh secret set AWS_ECR_PUSH_ROLE_ARN --body "$(terraform output -raw ci_ecr_push_role_arn)"
```

The data layer reads the state bucket name from its own `backend.hcl`, where `bucket` is set to the
same bucket as for the foundation layer. The following commands create the data volume, in
`ap-southeast-2a` by default; the variable `availability_zone` sets another availability zone. The
data layer blocks `terraform destroy`, so the data volume stays until its protection is removed from
the code.

```bash
cd infra/aws/data
cp backend.hcl.example backend.hcl          # copy the settings example
terraform init -backend-config=backend.hcl
terraform apply                             # create the data volume
```

To run a commit that is not on `main` on AWS, build the API image of that commit on the PC and push
it to ECR under a tag that starts with `local-`. The following commands run from the repository
root. `docker push --platform linux/amd64` pushes the image for the instance's platform alone.

```bash
registry="$(aws sts get-caller-identity --query Account --output text).dkr.ecr.ap-southeast-2.amazonaws.com"
image="$registry/learning-early-warning/api:local-$(git rev-parse --short HEAD)"
aws ecr get-login-password --region ap-southeast-2 | docker login --username AWS --password-stdin "$registry"
docker build --file services/api/Dockerfile --tag "$image" .
docker push --platform linux/amd64 "$image"
```

The runtime layer reads the state bucket name from its own `backend.hcl` in the same way.
`terraform apply` takes two values. The first is the tag of the API image to run: a full commit SHA
that CI pushed, or a `local-` tag. The second is the model version that the model service loads.
While it plans, Terraform looks the tag up in ECR, and reads the model file
`data/models/risk/<version>/model.json` that the training step wrote on the PC
([ADR 0029](docs/adr/0029-model-file-delivery.md)). The plan stops when the tag is not in ECR, when
the model file is missing, or when the file's `modelVersion` is another version. The plan also
stops when the data layer has not been created.

```bash
cd infra/aws/runtime
cp backend.hcl.example backend.hcl                                          # copy the settings example
terraform init -backend-config=backend.hcl
terraform apply -var image_tag=<tag> -var risk_model_version=<version>      # tag: a full commit SHA, or local-<short SHA>
```

When the instance first starts, it installs Docker, mounts the data volume and signs in to ECR. On a
new data volume, the instance creates a file system and random passwords for PostgreSQL, Redis and
MongoDB; on a data volume used before, it keeps both, so the passwords match the data on the volume.
The instance writes the model file to the data volume when that version is not there yet, and starts
the compose stack with the model service. When the database has no learners, the instance adds the
synthetic data of the seed command. In a trial on 2026-12-12 with a data volume used before, the
health checks of the API and the model service on the instance passed 114 and 115 seconds after
`terraform apply` started. The trial used the default instance type `c7i-flex.large` in
`ap-southeast-2a` and Docker Compose 5.8.1, and the instance had no image cached.

The instance opens no inbound port, and an engineer reaches it through Session Manager. The output
`shell_session_command` of the runtime layer is the command that opens a shell on the instance. The
output `port_forwarding_command` forwards `127.0.0.1:3000` on the PC to the API on the instance, and
the output `model_service_port_forwarding_command` forwards `127.0.0.1:3001` on the PC to the model
service. The port forwarding uses ports 3000 and 3001 on the PC, so first stop any process that
uses those ports on the PC; `docker compose stop api model` stops the API and model service
containers of the local stack. The following commands print the two port forwarding commands. Run
each printed command in a terminal of its own, and keep both running.

```bash
terraform output -raw port_forwarding_command                 # print the API's port forwarding command
terraform output -raw model_service_port_forwarding_command   # print the model service's port forwarding command
```

While the port forwarding runs, the deployment check script runs the whole flow on the instance and
stops at the first step that fails. The script sends three learning events, waits until the worker
has stored them, runs the nightly aggregation of the day before the cutoff date on the instance
through Systems Manager Run Command, runs a prediction, and reads the at-risk learner list. Its
parameters are in the comment at the top of `scripts/deployment/check-deployment.sh`. The cutoff
date must be day 7 to day 70 of a seeded course run.

```bash
../../../scripts/deployment/check-deployment.sh --as-of-date <YYYY-MM-DD>   # check the whole flow on the instance
```

The learning event queue is kept on the instance's root volume, so learning events that wait in the
queue are lost when the runtime layer is removed. Before the removal, check in
[Operator API](#operator-api) that all four job counts of the queue are zero. `terraform destroy`
stops the instance, which shuts the databases down, before it detaches the data volume.

```bash
curl http://127.0.0.1:3000/operator/ingestion                               # check that the queue is empty
terraform destroy -var image_tag=<tag> -var risk_model_version=<version>    # remove the runtime layer
```

## Tests and CI

`scripts/check.sh` runs every check in a fixed order and stops at the first check that fails. The
script needs the following:

- **Node.js**: with `npm ci` done.
- **uv**: uv installs Python 3.14 and the Python packages in the versions in `ml/uv.lock`. When the
  lock file does not match `ml/pyproject.toml`, uv stops.
- **A running Docker engine**: the following checks use Docker.
  - The integration and end-to-end tests: they start PostgreSQL, Redis and MongoDB in containers.
  - The container image build
  - The container image scan, the Terraform checks, the link check and the secret scan: they run in
    containers pinned to a version.
- **Network access**: uv downloads the Python packages, and the Terraform validation downloads the
  AWS provider.

```bash
bash scripts/check.sh
```

The script runs the following checks in this order.

| Check | Tool | Scope |
| --- | --- | --- |
| Formatting | Prettier | Code and configuration files, except Markdown |
| Lint | ESLint, with typescript-eslint as its TypeScript parser and rules | `services/api` |
| Type check | `tsc --noEmit` | `services/api` |
| Unit, integration and end-to-end tests with line coverage | Vitest, Testcontainers, Supertest | `services/api`, fails below 80% line coverage |
| Container image build | Docker | `services/api/Dockerfile` |
| Container image scan | Trivy | The API image; fails on high or critical findings that have a fixed version |
| Python formatting | `ruff format --check` | `ml` |
| Python lint | `ruff check` | `ml` |
| Python type check | mypy, strict mode | `ml` |
| Python tests with line coverage | pytest, pytest-cov | `ml`, fails below 80% line coverage |
| Terraform formatting | `terraform fmt` | `infra/` |
| Terraform validation | `terraform validate` | Each layer in `infra/aws/`, without connecting to its state bucket |
| Terraform lint | TFLint, with its recommended Terraform rules | `infra/` |
| Infrastructure configuration scan | Trivy | `infra/`; fails on any finding, except the ones that a comment in the code marks as an exception with its reason |
| Markdown lint | markdownlint-cli2 | Markdown files in the repository |
| English and Korean document pairs | `scripts/check-doc-pairs.mjs` | Each `X.md` has `X.ko.md` with the same top link, link language, headings and number of code blocks |
| Internal link check | lychee, offline | Links between files in the repository, including links to headings |
| Secret scan | gitleaks | The files that git can commit, and the git history |

The three kinds of tests are in `services/api`. Unit tests sit next to the code that they test, in
`src/**/*.spec.ts`, and need no database. Integration tests, in `test/*.integration-spec.ts`, check
the migrations, the database constraints and the seed command against PostgreSQL, and the worker and
the nightly aggregation against PostgreSQL, Redis and MongoDB. End-to-end tests, in
`test/*.e2e-spec.ts`, send HTTP requests to the whole API with Supertest. For the integration and
end-to-end tests, Testcontainers starts one PostgreSQL, one Redis and one MongoDB container per kind
of test, and each test file uses databases and queues of its own. The coverage check runs the three
kinds of tests together, so a line counts as covered when at least one test of any kind runs it. The
following commands run one kind of test alone, without the coverage check.

```bash
npm run test:unit --workspace services/api         # unit tests
npm run test:integration --workspace services/api  # integration tests
npm run test:e2e --workspace services/api          # end-to-end tests
```

The Python tests are in `ml/tests`. They build a small synthetic zip in the published OULAD file
format, so they download nothing, and the contract tests read the files in `contracts/risk-model/`.
The following command runs the Python tests alone, without the coverage check.

```bash
uv run --directory ml pytest --no-cov
```

CI runs as the GitHub Actions workflow `.github/workflows/ci.yml`. The workflow runs when a pull
request is opened or gets new commits, and on every push to the `main` branch. It checks out the
full git history for the secret scan, sets up Node.js from `.nvmrc`, runs `npm ci`, sets up the uv
version that `ml/pyproject.toml` names, and then runs `bash scripts/check.sh`. A PC and CI therefore
run the same checks in the same order.

On a push to `main`, a second job, the publishing job, runs after the checks pass. The publishing
job builds the API image, runs the same image scan on it, and pushes it to ECR tagged with the full
commit SHA ([ADR 0009](docs/adr/0009-ci-image-publishing.md)). When the GitHub secret
`AWS_ECR_PUSH_ROLE_ARN` is not set, as in a fork of this repository, the publishing job pushes
nothing.

## Measurements

### At-risk learner query

The at-risk learner API builds its list from the `risk_prediction` table, which grows by one row per
enrollment for every prediction run. Without an index that fits the list, the query reads the tables
in full. The index setups of [ADR 0027](docs/adr/0027-at-risk-learner-query-index.md) were compared
on 6 million synthetic predictions in the local stack. With the chosen indexes, the query reads only
the latest prediction run of the requested course run, in list order.

| Metric | Before the indexes | After the indexes |
| --- | ---: | ---: |
| Median execution time of the query | 522.5 ms | 0.067 ms |
| Median response time of the API | 540.0 ms | 2.6 ms |

The data, the method and the commands that repeat the measurement are in
[At-risk learner query measurement](docs/measurements/at-risk-query.md).

### Learning event ingestion

The learning event API adds events to a queue, and one worker stores the events from the queue in
MongoDB. In the local stack, k6 sent events to `POST /learning-events` at 1,000 and 3,000 events a
second for 30 seconds each, and the queue was recorded every second.

| Load (events) | API response time p95 | Largest backlog (events) | Stored |
| --- | ---: | ---: | --- |
| 1,000 a second | 2.66 ms | 12 | As they came |
| 3,000 a second | 1.99 ms | 32,519 | All, about 14 seconds after the load stopped |

At both loads the API accepted every request, and no event failed. The setup, the results and the
commands that repeat the measurement are in
[Learning event ingestion load measurement](docs/measurements/learning-event-ingestion.md).

## Operations

### Operator API

The operator API is a set of read-only endpoints that report the state of the running services,
without authentication ([ADR 0030](docs/adr/0030-operator-api.md)). The API listens on
`127.0.0.1:3000`, and the model service (compose profile `model`) on `127.0.0.1:3001`. On AWS, the
port forwarding in [Deployment on AWS](#deployment-on-aws) reaches the same ports.

| Endpoint | Response |
| --- | --- |
| `GET /operator/ingestion` (API) | `queue`: the job counts of the learning event queue in `waiting`, `active`, `delayed` and `failed`. `aggregationRuns`: the last 7 nightly aggregation runs, latest start first, with `activityDate`, `status`, `startedAt`, `finishedAt`, `eventsRead`, `rowsWritten` and `eventsSkipped` (the counts are `null` for a failed run). `503 Service Unavailable` when Redis fails |
| `GET /operator/prediction-runs` (API) | `predictionRuns`: the recent prediction runs, latest end first, with `courseRunId`, `asOfDate`, `modelVersion`, `learnerCount`, `newPredictionCount` and `finishedAt`. Query `limit`: an integer from 1 to 100, default 20; any other value gets `400 Bad Request` |
| `GET /operator/model` (model service) | `modelVersion`, `trainedAt`, `features`: the loaded model's version, training time and feature names in model file order |

Common checks:

| Check | Value to read |
| --- | --- |
| A model change or rollback took effect | The `modelVersion` of `/operator/model` equals the `modelVersion` of the latest prediction run |
| The queue is empty before the runtime layer is deleted | All four `queue` values are 0 (ADR 0028's [Consequences](docs/adr/0028-data-volume.md#consequences)) |
| A nightly aggregation failed | The `status` in `aggregationRuns` is `failed` |

The following commands call the three endpoints, locally or through the port forwarding.

```bash
curl -s http://127.0.0.1:3000/operator/ingestion                  # Queue job counts and recent nightly aggregations
curl -s "http://127.0.0.1:3000/operator/prediction-runs?limit=5"  # The last 5 prediction runs
curl -s http://127.0.0.1:3001/operator/model                      # The loaded model's version and features
```

## Acknowledgements

### Open-source software

This project is built on the following open-source software. Thanks to the people who make and
maintain each project.

- **The service**: Ajv, ajv-formats, the Anthropic TypeScript SDK, BullMQ, class-transformer,
  class-validator, Drizzle ORM, ioredis, the MongoDB Node.js Driver, NestJS with Express, Node.js,
  node-postgres, prom-client, RxJS, MongoDB® Community Server 9.0, PostgreSQL and Redis® Open Source
  8.12 (MongoDB and Redis unmodified, from their official container images)
- **Risk model training**: Apache Arrow (PyArrow), NumPy, pandas, Python, python-dotenv,
  scikit-learn and uv
- **Tests and checks**: Drizzle Kit, ESLint, gitleaks, jsonschema, lychee, markdownlint-cli2, mypy,
  pandas-stubs, Prettier, pytest, pytest-cov, Ruff, Supertest, Testcontainers, TFLint, Trivy,
  TypeScript, typescript-eslint and Vitest
- **Containers and deployment**: Docker Compose, the GitHub Actions `astral-sh/setup-uv`,
  `aws-actions/amazon-ecr-login` and `aws-actions/configure-aws-credentials`, Terraform, and the
  Terraform AWS provider
- **Measurements**: k6, run from its Docker image on the PC

### Dataset

The risk model is trained on the Open University Learning Analytics Dataset (OULAD) by Jakub
Kuzilek, Martin Hlosta and Zdenek Zdrahal.

- **Publication**: The dataset is published in the UCI Machine Learning Repository
  (<https://doi.org/10.24432/C5KK69>) under the
  [Creative Commons Attribution 4.0 International License](https://creativecommons.org/licenses/by/4.0/).
- **Description**: Kuzilek, J., Hlosta, M. and Zdrahal, Z., "Open University Learning Analytics
  dataset", Scientific Data 4, 170171 (2017), <https://doi.org/10.1038/sdata.2017.171>

This repository does not contain the dataset. Instead, the `ingest` command downloads it and
converts its tables from CSV to Parquet, and the `train` command computes the training features from
those tables.

### Trademarks

- Anthropic and Claude are trademarks of Anthropic, PBC.
- Amazon Web Services and AWS are trademarks of Amazon.com, Inc. or its affiliates.
- k6 is a trademark of Grafana Labs.
- MongoDB is a registered trademark of MongoDB, Inc.
- Python is a registered trademark of the Python Software Foundation.
- Redis is a registered trademark of Redis Ltd. Any rights therein are reserved to Redis Ltd.
- Terraform is a trademark of HashiCorp.

Other names are trademarks of their respective owners. This project is not affiliated with,
sponsored by or endorsed by any company or project named in this README.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
