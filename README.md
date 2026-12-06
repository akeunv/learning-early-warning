# Learning Early Warning

English | [한국어](README.ko.md)

Learning Early Warning is a backend service that helps tutors of online courses notice early which
learners may need help. The service is under development: at this stage the API serves health
checks, and each section below is written when the part it describes is built.

This is a personal project for education and portfolio purposes; the learners and activity inside
the service are synthetic data.

## Architecture

## Role requirements and evidence

## Components

## Design decisions

The design decisions are recorded as architecture decision records (ADRs) in `docs/adr/`.

- [ADR 0001: Repository layout and toolchain](docs/adr/0001-repository-layout-and-toolchain.md)

## Build and run

The API runs on Node.js 26, the version in `.nvmrc`, and uses npm. The root `package.json` declares
the TypeScript parts as npm workspaces, so one `npm ci` at the repository root installs the
dependencies of every part. The following commands start the API for development.

```bash
npm ci                                      # install the dependencies from the lock file
npm run start:dev --workspace services/api  # start the API and restart it when a file changes
```

The API listens on port 3000 by default, and the `PORT` environment variable sets another port. The
API serves two health check endpoints, and each endpoint returns status 200 with `{"status":"ok"}`:

- `GET /health/live` reports liveness, that is, whether the process runs.
- `GET /health/ready` reports readiness, that is, whether the API accepts requests. At this stage
  readiness reports the same result as liveness.

The following commands compile the API and run the compiled code.

```bash
npm run build --workspace services/api          # compile the TypeScript code into services/api/dist
npm run start:prod --workspace services/api     # run the compiled API
```

## Tests and CI

`scripts/check.sh` runs every check in a fixed order and stops at the first check that fails. The
script needs Node.js with `npm ci` done, and Docker, because the link check and the secret scan run
from Docker images pinned to a version.

```bash
bash scripts/check.sh
```

The script runs the following checks in this order.

| Check | Tool | Scope |
| --- | --- | --- |
| Formatting | Prettier | Code and configuration files (Markdown is formatted by hand) |
| Lint | ESLint with typescript-eslint | `services/api` |
| Type check | `tsc --noEmit` | `services/api` |
| Unit and end-to-end tests with line coverage | Vitest, Supertest | `services/api`, fails below 80% line coverage |
| Markdown lint | markdownlint-cli2 | Markdown files in the repository |
| Internal link check | lychee, offline | Links between files in the repository, including links to headings |
| Secret scan | gitleaks | The working tree and the git history |

Unit tests sit next to the code that they test, in `services/api/src/**/*.spec.ts`. End-to-end tests
send HTTP requests to the whole API with Supertest and are in `services/api/test/`. The line
coverage counts both kinds of tests together. The following commands run one kind of test alone,
without the coverage check.

```bash
npm run test:unit --workspace services/api  # unit tests
npm run test:e2e --workspace services/api   # end-to-end tests
```

The GitHub Actions workflow `.github/workflows/ci.yml` runs on every pull request and on every push
to `main`. The workflow checks out the full git history for the secret scan, sets up Node.js from
`.nvmrc`, runs `npm ci` and then runs `bash scripts/check.sh`. A PC and CI therefore run the same
checks in the same order.

## Measurements

## Operations

## Limitations and extension paths

## Acknowledgements

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
