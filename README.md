# Learning Early Warning

English | [한국어](README.ko.md)

[![CI](https://github.com/akeunv/learning-early-warning/actions/workflows/ci.yml/badge.svg)](https://github.com/akeunv/learning-early-warning/actions/workflows/ci.yml)

Learning Early Warning is a backend service that helps tutors of online courses notice early which
learners may need help. It stores learning events, counts them each night, scores each learner's
risk with a model trained on a public dataset, and lists the at-risk learners with their risk
reasons and a summary that an LLM wrote. This is a personal project for education and portfolio
purposes; the learners and activity inside the service are synthetic data.

**Stack**: TypeScript, NestJS, BullMQ, Redis, MongoDB, PostgreSQL, Python, scikit-learn, the
Anthropic API, Docker Compose, Terraform, AWS and GitHub Actions

- [Learning event ingestion load](#learning-event-ingestion-load): while 3,000 events a second were
  sent for 30 seconds, API response time p95 1.99 ms, and all queued events stored about 14 seconds
  after the load ended
- [At-risk learner query](#at-risk-learner-query): median query time from 522.5 ms to under 0.1 ms
  with a composite index
- [Risk model training](#risk-model-training): a logistic regression with an evaluation ROC AUC of
  0.70 on 2014J, scored from a model file checked against a contract
- [Weekly summary](#weekly-summary): LLM summaries checked against a JSON Schema before storage
- [Deployment on AWS](#deployment-on-aws): Terraform in three layers, an instance with no inbound
  port
- [Tests and CI](#tests-and-ci): unit, integration and end-to-end tests with 95% line coverage
  (fails below 80%), and one check script that a PC and CI run the same way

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
2. **Nightly aggregation**: The aggregation that runs each night is run by a command once for each
   of the 14 days and records each day's activity in `daily_activity`
   ([ADR 0015](docs/adr/0015-nightly-aggregation.md)).
3. **Prediction and weekly summaries**: The model service runs a prediction for the course run at
   the cutoff date 2026-11-19 (day 49 of the course run) and adds a weekly summary job to the queue.
   The worker then writes the summaries, as described in [Weekly summary](#weekly-summary).
4. **Tutor's list**: The first two learners on the tutor's at-risk learner list show their risk
   score, risk reasons and weekly summary.
5. **Operator API**: The operator API shows the prediction run that has just finished, as described
   in [Operator API](#operator-api).

## Architecture

The service runs as one docker compose stack. The API, the worker and the model service run as
containers of one image, and the training command runs on a PC apart from the stack. The diagram
follows the data from a learning event to the tutor's list.

```mermaid
flowchart LR
  client["Client"] -->|learning events| api
  tutor["Tutor"] -->|at-risk learner list| api
  subgraph stack["docker compose stack"]
    api["API"]
    redis[("Redis<br/>BullMQ queues")]
    worker["Worker"]
    mongodb[("MongoDB<br/>learning events")]
    postgres[("PostgreSQL")]
    model["Model service"]
  end
  api -->|one job per event| redis
  redis -->|jobs| worker
  worker -->|stores events,<br/>reads them each night| mongodb
  worker -->|daily_activity,<br/>weekly_summary| postgres
  model -->|reads daily_activity,<br/>writes risk_prediction| postgres
  model -->|weekly summary job| redis
  worker -->|summary request| llm["LLM provider<br/>Anthropic API"]
  api -->|domain data, predictions<br/>and summaries| postgres
  training["Training command<br/>on a PC"] -->|model file| store["Object store<br/>e.g. local folder"]
  store -->|loaded at start-up| model
```

## Components

### API

The API is a NestJS application. It serves the learner endpoints, the tutor's at-risk learner list
and the operator API, and takes learning events. It keeps courses, learners, enrollments and
submissions in PostgreSQL through Drizzle ORM, and a separate command applies the schema migrations
before the API starts ([ADR 0002](docs/adr/0002-data-access-library.md),
[ADR 0003](docs/adr/0003-schema-migrations.md)). Every error is returned as an RFC 9457 Problem
Details response ([ADR 0005](docs/adr/0005-api-error-responses.md)). The endpoints and settings are
in [`services/api/README.md`](services/api/README.md).

### Learning event ingestion

A client sends up to 100 learning events in one request. The API checks each event against the
learning event contract, a JSON Schema file ([ADR 0014](docs/adr/0014-learning-event-contract.md)),
puts one job per event on a BullMQ queue in Redis and answers `202 Accepted`
([ADR 0011](docs/adr/0011-learning-event-queue.md)). The worker is a separate process
([ADR 0016](docs/adr/0016-worker-process.md)) and stores each event in MongoDB keyed by its event
ID, so an event sent more than once is stored once
([ADR 0012](docs/adr/0012-learning-event-idempotency.md)). When MongoDB fails, the worker tries an
event up to five times with a growing delay, and an event that fails every attempt stays in the
queue's failed set until a command moves it back
([ADR 0013](docs/adr/0013-learning-event-retries.md)).

### Nightly aggregation

Every night at 02:00 UTC, the worker writes the counts of the learning events of the UTC day before
per learner and material to the PostgreSQL table `daily_activity`, replacing that day's rows in one
transaction, so a rerun gives the same rows ([ADR 0015](docs/adr/0015-nightly-aggregation.md)). Each
run records the events it read and the rows it wrote in `aggregation_run`, which the operator API
shows. The model service computes its features from `daily_activity`.

### Risk model training

The risk model gives each learner a risk score between 0 and 1: the higher the score, the more
likely the learner is to withdraw from or fail a course run. The training command is
`early-warning-ml`, a Python program in `ml/`.

```bash
uv run --directory ml early-warning-ml ingest --source oulad
uv run --directory ml early-warning-ml train --model-version 2026-12-10.1
```

`ingest` downloads OULAD, a public dataset from the Open University, and converts each table to a
Parquet file ([ADR 0018](docs/adr/0018-oulad-ingestion.md)). `train` fits a logistic regression from
scikit-learn on one training example per learner at each weekly snapshot. It trains on the course
runs that started from February 2013 to February 2014 (2013B, 2013J, 2014B) and evaluates on those
that started in October 2014 (2014J) ([ADR 0019](docs/adr/0019-risk-model-training.md)). In the run
on 2026-12-10, the evaluation ROC AUC was 0.70.

The training command writes the model file `model.json` and the evaluation results `metrics.json` to
`models/risk/<model version>/` in an object store, such as a local folder. By default the object
store is the `data` folder at the repository root, and the setting `OBJECT_STORAGE_DIR` names
another folder. The model file's format is a contract between the training command and any program
that computes scores from it; its JSON Schema and example files are in `contracts/risk-model/`
([ADR 0020](docs/adr/0020-risk-model-contract.md)).

### Model service

The model service is a separate process that computes risk scores with a trained model file and
records them in PostgreSQL ([ADR 0021](docs/adr/0021-model-service-process.md)). At start-up it
checks the model file named by the setting `RISK_MODEL_VERSION` against the contract and stops when
the file does not match. To roll back a model, restart the service with the earlier model version
and run the prediction for the same cutoff date again
([ADR 0024](docs/adr/0024-model-loading-and-rollback.md)).

A prediction run computes risk scores for one course run at one cutoff date, from day 7 to day 70 of
the course run ([ADR 0022](docs/adr/0022-prediction-runs.md)). The service computes the same five
features as in training from `daily_activity` in one SQL query, and records each learner's risk
score and risk reasons in `risk_prediction`. The risk reasons hold up to two features that raised
the score, in order of influence, and are empty when no feature raised it
([ADR 0023](docs/adr/0023-risk-predictions-and-reasons.md)). The service exposes its counts of
prediction runs and predictions at `GET /metrics` in the Prometheus text format
([ADR 0025](docs/adr/0025-model-service-metrics.md)).

The tutor's at-risk learner list is served by the API from the records of the latest prediction run,
so the API needs no model file ([ADR 0026](docs/adr/0026-at-risk-learner-api.md)).

### Weekly summary

Learners on the tutor's list come with a summary of one or two sentences that an LLM wrote. The LLM
writes it from the recorded values of one risk prediction, and the tutor reads the reasons for the
risk score in these sentences.

- **Separate from the prediction**: when a prediction run succeeds, the model service queues a job
  and the worker writes the summaries, so a slow or silent LLM provider does not affect the
  predictions or the tutor's list ([ADR 0032](docs/adr/0032-weekly-summary-job.md)).
- **Retries and a cost cap**: only short failures are retried, a job that runs again skips the
  predictions that already have a summary, and each run has a cap on its summaries (50 by default).
- **A replaceable provider**: the implementation that calls the Messages API through the Anthropic
  TypeScript SDK sits behind the interface `WeeklySummaryWriter`, and the default model is Claude
  Haiku 5.5 ([ADR 0031](docs/adr/0031-weekly-summary-writer.md)).
- **Minimal personal data**: a request carries no learner ID or name, only the feature values, the
  risk score and the risk reasons.
- **Checked and traceable output**: only a response that passes the output schema of the versioned
  summary contract is stored, with the model name and the contract version
  ([ADR 0033](docs/adr/0033-weekly-summary-contract.md),
  [ADR 0034](docs/adr/0034-weekly-summary-storage.md)).

In a run on the local stack with the synthetic data on 2026-12-13, the job wrote 50 summaries in
about 72 seconds, with 48,750 input tokens and 4,138 output tokens.

The API key `ANTHROPIC_API_KEY` stays in the local `.env` file only. The key is not passed to the
runtime layer on AWS, so the deployment on AWS runs with the weekly summaries off.

## Design decisions

The design decisions are recorded as architecture decision records (ADRs) in `docs/adr/`.

### Repository and API

- [ADR 0001: Repository layout and toolchain](docs/adr/0001-repository-layout-and-toolchain.md)
- [ADR 0002: PostgreSQL access library for the API - Drizzle ORM](docs/adr/0002-data-access-library.md)
- [ADR 0003: PostgreSQL schema migrations - a separate command before the API starts](docs/adr/0003-schema-migrations.md)
- [ADR 0004: PostgreSQL primary keys and indexes - UUIDv7 keys and foreign key indexes](docs/adr/0004-primary-keys-and-indexes.md)
- [ADR 0005: API error responses - RFC 9457 Problem Details](docs/adr/0005-api-error-responses.md)

### Learning event ingestion and aggregation

- [ADR 0011: Learning event ingestion - a BullMQ queue between the API and MongoDB](docs/adr/0011-learning-event-queue.md)
- [ADR 0012: Learning event ingestion - idempotency by the client's event ID](docs/adr/0012-learning-event-idempotency.md)
- [ADR 0013: Learning event ingestion - five attempts with backoff, then the failed set](docs/adr/0013-learning-event-retries.md)
- [ADR 0014: Learning event contract - a JSON Schema file checked with Ajv](docs/adr/0014-learning-event-contract.md)
- [ADR 0015: Nightly aggregation - recompute one UTC day and replace it in one transaction](docs/adr/0015-nightly-aggregation.md)
- [ADR 0016: Worker process - the API image run as a separate process](docs/adr/0016-worker-process.md)

### Risk model and prediction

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

### Weekly summary writing and storage

- [ADR 0031: Weekly summary writer - the Anthropic API through its SDK, behind an interface](docs/adr/0031-weekly-summary-writer.md)
- [ADR 0032: Weekly summary job - one queued job per prediction run, run by the worker](docs/adr/0032-weekly-summary-job.md)
- [ADR 0033: Weekly summary contract - prompt and formats as files, the response checked before storage](docs/adr/0033-weekly-summary-contract.md)
- [ADR 0034: Weekly summary storage - a table keyed by risk prediction, shown in the tutor list](docs/adr/0034-weekly-summary-storage.md)

### Container image, CI and deployment

- [ADR 0006: API container image - a minimal Debian slim image run without privileges](docs/adr/0006-api-container-image.md)
- [ADR 0007: API container image scan - Trivy on an exported image before merging](docs/adr/0007-api-image-scan.md)
- [ADR 0008: Terraform state - an S3 bucket that the foundation layer creates, started from local state](docs/adr/0008-terraform-state-storage.md)
- [ADR 0009: CI image publishing - a GitHub OIDC role that trusts the main branch only](docs/adr/0009-ci-image-publishing.md)
- [ADR 0010: Runtime layer - one EC2 instance in the default VPC, reached through Session Manager only](docs/adr/0010-runtime-host-and-access.md)
- [ADR 0028: Data layer - an EBS volume kept when the runtime layer is deleted](docs/adr/0028-data-volume.md)
- [ADR 0029: Runtime layer - the model file delivered in the user data](docs/adr/0029-model-file-delivery.md)
- [ADR 0030: Operator API - read-only status endpoints](docs/adr/0030-operator-api.md)

## Build and run

The docker compose stack needs Docker with Docker Compose v2. The stack starts PostgreSQL, Redis and
MongoDB, applies the database migrations with a one-off `migrate` service, and then starts the API
and the worker. To start the stack and fill the database with synthetic data, run the following
commands in order from the repository root. After the first command copies `.env.example` to `.env`,
set passwords in `POSTGRES_PASSWORD`, `REDIS_PASSWORD` and `MONGODB_PASSWORD` in `.env` before the
next command. git ignores `.env`.

```bash
cp .env.example .env                                   # copy .env.example to .env
docker compose up --build --detach --wait              # build the API image and start the stack
docker compose run --rm migrate node dist/cli/seed.js  # add synthetic courses and learners
```

The following commands check that the stack answers requests. The stack's API takes requests on
`127.0.0.1:3000`. The first command returns status 200 when the API is connected to PostgreSQL and
Redis, and the second returns the course runs that the seed command added.

```bash
curl -i http://127.0.0.1:3000/health/ready  # check the API and its PostgreSQL and Redis connections
curl http://127.0.0.1:3000/course-runs      # list the synthetic course runs
```

How to start the model service too, how to run the API on a PC, the settings of each process, the
seed options and the endpoints, including the fields of the tutor's list, are in
[`services/api/README.md`](services/api/README.md).

## Deployment on AWS

The Terraform code in `infra/aws/` deploys the docker compose stack to AWS in three layers. The
foundation layer, with the Terraform state bucket, ECR, the IAM role for CI and a cost budget, and
the data layer, one EBS volume, are kept; the runtime layer, one EC2 instance, is created only to
try or demonstrate the service. The runtime layer opens no inbound port, so it is reached through
Session Manager. After a deployment, a deployment check script run from the PC confirms that the
service works from learning events to the tutor's list.

The runtime layer costs about 0.12 USD an hour. After it is deleted, only the data volume (0.96 USD
a month) and the storage of the foundation layer cost money. The resources that each layer creates,
the commands from deployment to deletion, and how to check that a deployment works are in the
[AWS deployment guide](infra/aws/README.md).

## Tests and CI

`scripts/check.sh` runs every check in a fixed order and stops at the first check that fails
([ADR 0001](docs/adr/0001-repository-layout-and-toolchain.md)). The script needs the following:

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

The unit tests sit next to the code they test in `services/api/src/**/*.spec.ts`, and the
integration and end-to-end tests are in `services/api/test/`. Coverage is measured over one run of
all three kinds. The following commands run one kind of test without the coverage check.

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
version that `ml/pyproject.toml` names, and then runs `bash scripts/check.sh`.

On a push to `main`, the publishing job runs after the check job passes. The publishing job builds
the API image, runs the same image scan on it, and pushes it to ECR tagged with the full commit SHA
([ADR 0009](docs/adr/0009-ci-image-publishing.md)). When the GitHub secret `AWS_ECR_PUSH_ROLE_ARN`
is not set, as in a fork of this repository, the publishing job pushes nothing.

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

### Learning event ingestion load

In the local stack with one worker, k6 sent events to `POST /learning-events` at 1,000 and 3,000
events a second for 30 seconds each, and the job counts of the queue were recorded every second.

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
without authentication ([ADR 0030](docs/adr/0030-operator-api.md)). The API takes requests on
`127.0.0.1:3000`, and the model service, started with the compose profile `model`, on
`127.0.0.1:3001`. On a deployment on AWS, the commands below work as they are while the
[Session Manager port forwarding](infra/aws/README.md#access-and-checks) is open.

| Endpoint | Response |
| --- | --- |
| `GET /operator/ingestion` (API) | `queue`: the job counts of the learning event queue in `waiting`, `active`, `delayed` and `failed`. `aggregationRuns`: the last 7 nightly aggregation runs, latest start first, with `activityDate`, `status`, `startedAt`, `finishedAt`, `eventsRead`, `rowsWritten` and `eventsSkipped` (the counts are `null` for a failed run). `503 Service Unavailable` when Redis fails |
| `GET /operator/prediction-runs` (API) | `predictionRuns`: the recent prediction runs, latest end first, with `courseRunId`, `asOfDate`, `modelVersion`, `learnerCount`, `newPredictionCount` and `finishedAt`. Query `limit`: an integer from 1 to 100, default 20; any other value gets `400 Bad Request` |
| `GET /operator/model` (model service) | `modelVersion`, `trainedAt`, `features`: the loaded model's version, training time and feature names in model file order |

The following are common checks with the operator API.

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
  node-postgres, prom-client and RxJS
- **Database and queue servers**: MongoDB® Community Server 9.0, PostgreSQL and Redis® Open Source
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

The risk model is trained on OULAD, a public dataset from the Open University made by Jakub Kuzilek,
Martin Hlosta and Zdenek Zdrahal.

- **Publication**: The dataset is published in the UCI Machine Learning Repository
  (<https://doi.org/10.24432/C5KK69>) under the
  [Creative Commons Attribution 4.0 International License](https://creativecommons.org/licenses/by/4.0/).
- **Description**: Kuzilek, J., Hlosta, M. and Zdrahal, Z., "Open University Learning Analytics
  dataset", Scientific Data 4, 170171 (2017), <https://doi.org/10.1038/sdata.2017.171>

This repository does not contain the dataset. The `ingest` command downloads it
([Risk model training](#risk-model-training)). The `ingest` command converts the tables from CSV to
Parquet, and the `train` command computes the training features from those tables.

### Trademarks

- Amazon Web Services and AWS are trademarks of Amazon.com, Inc. or its affiliates.
- Anthropic and Claude are trademarks of Anthropic, PBC.
- Apache Arrow, Arrow and Apache are trademarks of The Apache Software Foundation.
- Docker is a trademark or registered trademark of Docker, Inc. in the United States and/or other
  countries.
- ESLint and Node.js are registered trademarks of the OpenJS Foundation.
- GitHub is a trademark of GitHub, Inc., registered in the United States and other countries.
- k6 is a trademark of Grafana Labs.
- MongoDB is a registered trademark of MongoDB, Inc.
- NumPy, pandas and scikit-learn are trademarks of NumFOCUS.
- PostgreSQL is a trademark or registered trademark of the PostgreSQL Community Association of
  Canada.
- Prometheus is a registered trademark of The Linux Foundation.
- Python is a registered trademark of the Python Software Foundation.
- Redis is a registered trademark of Redis Ltd. Any rights therein are reserved to Redis Ltd.
- Terraform is a trademark of HashiCorp.

Other names are trademarks of their respective owners. This project is not affiliated with,
sponsored by or endorsed by any company or project named in this README.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
