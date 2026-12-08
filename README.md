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
- [ADR 0008: Terraform state - an S3 bucket that the foundation layer creates, started from local state](docs/adr/0008-terraform-state-storage.md)
- [ADR 0009: CI image publishing - a GitHub OIDC role that trusts the main branch only](docs/adr/0009-ci-image-publishing.md)
- [ADR 0010: Runtime layer - one EC2 instance in the default VPC, reached through Session Manager only](docs/adr/0010-runtime-host-and-access.md)

## Build and run

The service runs as a docker compose stack, which needs Docker. The stack starts PostgreSQL, applies
the database migrations with a one-off `migrate` service, and then starts the API. The database
password comes from `.env` in the repository root, which git ignores. To start the stack and fill
the database with synthetic data, run the following commands in order from the repository root.
After the first command copies `.env.example` to `.env`, set a password in `POSTGRES_PASSWORD` in
`.env` before the next command.

```bash
cp .env.example .env                                   # copy .env.example to .env
docker compose up --build --detach --wait              # build the API image and start the stack
docker compose run --rm migrate node dist/cli/seed.js  # add synthetic courses and learners
```

The seed command creates 2,000 learners by default (`--learners`) from a random seed (`--seed`, 1
by default), and the same seed gives the same rows. The command leaves a database that already has
learners unchanged; `--reset` empties the domain tables first.

The following commands check that the stack answers requests. The stack's API takes requests on
`127.0.0.1:3000`, and its PostgreSQL takes connections on `127.0.0.1:5432`. The first returns status
200 when the API is connected to PostgreSQL, and the second returns the course runs that the seed
command added.

```bash
curl -i http://127.0.0.1:3000/health/ready  # check the API and its database connection
curl http://127.0.0.1:3000/course-runs      # list the synthetic course runs
```

For development, the API also runs directly on the PC against the PostgreSQL of the stack. The API
runs on Node.js 26, the version in `.nvmrc`, and the root `package.json` declares the TypeScript
parts as npm workspaces, so one `npm ci` at the repository root installs the dependencies of every
part. The API on the PC connects to PostgreSQL with `DATABASE_URL` from `services/api/.env`, so
after the second command creates that file, replace the password `change-me` in `DATABASE_URL` with
the value of `POSTGRES_PASSWORD` in the root `.env`. The API on the PC and the API of the stack both
use port 3000, so stop the stack's API container before you start the API on the PC.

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

## Deployment on AWS

The Terraform code in `infra/aws/` deploys the docker compose stack to AWS, in the Sydney region
(`ap-southeast-2`). The code has two layers, and each layer keeps its own Terraform state.

- The foundation layer, in `infra/aws/foundation`, is created once and kept. It holds the S3 bucket
  for the Terraform state of both layers, the ECR repository for the API image, the IAM role that CI
  uses to push the API image of each `main` commit to ECR, and a monthly cost budget with email
  alerts ([ADR 0008](docs/adr/0008-terraform-state-storage.md),
  [ADR 0009](docs/adr/0009-ci-image-publishing.md)).
- The runtime layer, in `infra/aws/runtime`, is created to try or demonstrate the service and
  removed when that work is done. It holds one EC2 instance that runs the compose stack, the
  instance's security group with no inbound rule, and the instance's IAM role
  ([ADR 0010](docs/adr/0010-runtime-host-and-access.md)).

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

The runtime layer also reads the state bucket name from its own `backend.hcl`, where `bucket` is set
to the same bucket as for the foundation layer. `terraform apply` takes the tag of the API image to
run: a full commit SHA that CI pushed, or a `local-` tag. Terraform looks the tag up in ECR while it
plans and stops when the tag is not there.

```bash
cd infra/aws/runtime
cp backend.hcl.example backend.hcl          # copy the settings example
terraform init -backend-config=backend.hcl
terraform apply -var image_tag=<tag>        # a full commit SHA, or local-<short SHA>
```

When the instance first starts, it installs Docker, signs in to ECR, creates a random database
password and starts the compose stack. In a trial on 2026-12-08, the API's health check on the
instance passed 98 seconds after `terraform apply` started. The trial used the default instance type
`c7i-flex.large` in `ap-southeast-2a`, the Amazon Linux 2023 image `ami-0447ae07d2969fb2e`, Docker
25.0.14 and Docker Compose 5.8.1, and the instance had no image cached.

The instance opens no inbound port, and an engineer reaches it through Session Manager. The output
`shell_session_command` of the runtime layer is the command that opens a shell on the instance, and
the output `port_forwarding_command` is the command that forwards `127.0.0.1:3000` on the PC to the
API on the instance. The port forwarding uses port 3000 on the PC, so first stop any API that uses
that port on the PC; `docker compose stop api` stops the API container of the local stack. The
following command prints the port forwarding command. Run the printed command in a second terminal,
and keep it running.

```bash
terraform output -raw port_forwarding_command   # print the port forwarding command
```

While the port forwarding runs, the following commands, in the first terminal, check the API on the
instance and then remove the runtime layer.

```bash
curl -i http://127.0.0.1:3000/health/ready  # check the API on the instance and its database
terraform destroy -var image_tag=<tag>      # remove the runtime layer
```

## Tests and CI

`scripts/check.sh` runs every check in a fixed order and stops at the first check that fails. The
script needs Node.js with `npm ci` done, and a running Docker engine: the integration and
end-to-end tests start PostgreSQL in a container, the image build uses Docker, and the image scan,
the Terraform checks, the link check and the secret scan run in containers pinned to a version. The
Terraform validation also needs network access, because it downloads the AWS provider.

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
| Terraform formatting | `terraform fmt` | `infra/` |
| Terraform validation | `terraform validate` | Each layer in `infra/aws/`, without connecting to its state bucket |
| Terraform lint | TFLint, with its recommended Terraform rules | `infra/` |
| Infrastructure configuration scan | Trivy | `infra/`; fails on any finding, except the ones that a comment in the code marks as an exception with its reason |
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

On a push to `main`, a second job, the publishing job, runs after the checks pass. The publishing
job builds the API image, runs the same image scan on it, and pushes it to ECR tagged with the full
commit SHA ([ADR 0009](docs/adr/0009-ci-image-publishing.md)). When the GitHub secret
`AWS_ECR_PUSH_ROLE_ARN` is not set, as in a fork of this repository, the publishing job pushes
nothing.

## Measurements

## Operations

## Acknowledgements

This project is built on open-source software. Thanks to the people who make and maintain these
projects:

- The service: Node.js, NestJS with Express, Drizzle ORM, node-postgres, class-validator,
  class-transformer, RxJS and PostgreSQL.
- Tests and checks: TypeScript, Vitest, Testcontainers, Supertest, ESLint, typescript-eslint,
  Prettier, markdownlint-cli2, Drizzle Kit, Trivy, gitleaks, lychee and TFLint.
- Containers and deployment: Docker Compose, Terraform, the Terraform AWS provider, and the GitHub
  Actions `aws-actions/configure-aws-credentials` and `aws-actions/amazon-ecr-login`.

Terraform is a trademark of HashiCorp. Amazon Web Services and AWS are trademarks of Amazon.com,
Inc. or its affiliates. Other names are trademarks of their respective owners. This project is not
affiliated with, sponsored by or endorsed by any company or project named in this README.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
