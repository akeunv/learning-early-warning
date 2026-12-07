# Learning Early Warning

English | [한국어](README.ko.md)

Learning Early Warning is a backend service that helps tutors of online courses notice early which
learners may need help. The service is under development: at this stage the API serves the learner
endpoints and health checks, and each section below is written when the part it describes is built.

This is a personal project for education and portfolio purposes; the learners and activity inside
the service are synthetic data.

## Architecture

## Components

## Design decisions

The design decisions are recorded as architecture decision records (ADRs) in `docs/adr/`.

- [ADR 0001: Repository layout and toolchain](docs/adr/0001-repository-layout-and-toolchain.md)
- [ADR 0002: PostgreSQL access library for the API - Drizzle ORM](docs/adr/0002-data-access-library.md)
- [ADR 0003: PostgreSQL schema migrations - a separate command before the API starts](docs/adr/0003-schema-migrations.md)
- [ADR 0004: PostgreSQL primary keys and indexes - UUIDv7 keys and foreign key indexes](docs/adr/0004-primary-keys-and-indexes.md)
- [ADR 0005: API error responses - RFC 9457 Problem Details](docs/adr/0005-api-error-responses.md)
- [ADR 0006: API container image - a minimal Debian slim image run without privileges](docs/adr/0006-api-container-image.md)
- [ADR 0007: API container image scan - Trivy on an exported image before merging](docs/adr/0007-api-image-scan.md)

## Build and run

The service runs as a docker compose stack, which needs Docker. The stack starts PostgreSQL, applies
the database migrations with a one-off `migrate` service, and then starts the API. The database
password comes from `.env` in the repository root, which git ignores; `.env.example` shows the
setting. To start the stack and fill the database with synthetic data, run the following commands in
order from the repository root.

```bash
cp .env.example .env                                   # create .env, then set POSTGRES_PASSWORD in it
docker compose up --build --detach --wait              # build the API image and start the stack
docker compose run --rm migrate node dist/cli/seed.js  # add synthetic courses and learners
```

The seed command creates 2,000 learners by default (`--learners`) from a random seed (`--seed`, 1
by default), and the same seed gives the same rows. The command leaves a database that already has
learners unchanged; `--reset` empties the domain tables first. The stack publishes the API on
`127.0.0.1:3000` and PostgreSQL on `127.0.0.1:5432`.

The following commands check that the stack answers requests. The first returns status 200 when the
API is connected to PostgreSQL, and the second returns the course runs that the seed command added.

```bash
curl -i http://127.0.0.1:3000/health/ready  # check the API and its database connection
curl http://127.0.0.1:3000/course-runs      # list the synthetic course runs
```

For development, the API also runs on the host against the PostgreSQL of the stack. The API runs on
Node.js 26, the version in `.nvmrc`, and the root `package.json` declares the TypeScript parts as
npm workspaces, so one `npm ci` at the repository root installs the dependencies of every part.

```bash
npm ci                                            # install the dependencies from the lock file
cp services/api/.env.example services/api/.env    # create the API's .env, then set the password in DATABASE_URL
docker compose stop api                           # free port 3000 for the API on the host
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

The API also serves two health check endpoints. `GET /health/live` returns status 200 while the
process runs. `GET /health/ready` returns status 200 when PostgreSQL answers a query, and status 503
when it does not; the docker compose stack uses this endpoint as the API's health check.

## Tests and CI

`scripts/check.sh` runs every check in a fixed order and stops at the first check that fails. The
script needs Node.js with `npm ci` done, and a running Docker engine: the integration and
end-to-end tests start PostgreSQL in a container, and the image build, the image scan, the link
check and the secret scan run in containers pinned to a version.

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
| Markdown lint | markdownlint-cli2 | Markdown files in the repository |
| Internal link check | lychee, offline | Links between files in the repository, including links to headings |
| Secret scan | gitleaks | The files that git can commit, and the git history |

The three kinds of tests are in `services/api`. Unit tests sit next to the code that they test, in
`src/**/*.spec.ts`, and need no database. Integration tests, in `test/*.integration-spec.ts`, check
the migrations, the database constraints and the seed command against PostgreSQL. End-to-end tests,
in `test/*.e2e-spec.ts`, send HTTP requests to the whole API with Supertest. For the integration and
end-to-end tests, Testcontainers starts one PostgreSQL container per kind of test, and each test
file creates a database of its own. The line coverage counts the three kinds together. The
following commands run one kind of test alone, without the coverage check.

```bash
npm run test:unit --workspace services/api         # unit tests
npm run test:integration --workspace services/api  # integration tests
npm run test:e2e --workspace services/api          # end-to-end tests
```

CI runs as the GitHub Actions workflow `.github/workflows/ci.yml`. The workflow runs when a pull
request is opened or gets new commits, and on every push to the `main` branch. It checks out the
full git history for the secret scan, sets up Node.js from `.nvmrc`, runs `npm ci` and then runs
`bash scripts/check.sh`. A PC and CI therefore run the same checks in the same order.

## Measurements

## Operations

## Acknowledgements

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
