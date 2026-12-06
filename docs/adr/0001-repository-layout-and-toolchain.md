# ADR 0001: Repository layout and toolchain

English | [한국어](0001-repository-layout-and-toolchain.ko.md)

- Status: Accepted
- Date: 2026-12-06

## Context

The service has parts in different languages: a REST API in TypeScript (NestJS), a model service
and training scripts in Python, and Terraform for the AWS deployment. The parts share contracts,
such as the learning event format and the model's inputs and outputs, and each contract is tested
on both sides. A change to a contract therefore touches more than one part at once.

The checks that guard the code, such as formatting, lint, type checks, tests, link checks and the
secret scan, must give the same result on a developer's PC and in CI. A check that passes only in
one place lets a broken change through, or blocks a correct one.

## Decision

All parts live in one repository, and each kind of part has its own top-level folder. A folder is
created when its first code is written.

| Folder | Contents |
| --- | --- |
| `services/` | Services that run as containers, such as `services/api` (NestJS) |
| `ml/` | The data ingestion command-line tool and the model training scripts |
| `contracts/` | Contract files between parts, read by the tests of both sides |
| `infra/terraform/` | Terraform for the AWS deployment |
| `docs/adr/` | Architecture decision records |
| `scripts/` | Scripts for development and CI, such as `scripts/check.sh` |

The TypeScript parts use Node.js 26, a long-term support (LTS) release, and npm. The root
`package.json` declares the TypeScript parts as npm workspaces, so the repository has one lock file.
The API uses NestJS 12, which ships as ECMAScript modules (ESM) only, so the API is an ESM project
and its tests run on Vitest, which runs ESM without extra settings. Lint uses ESLint with
typescript-eslint, and formatting uses Prettier.

The root `package.json` sets an npm `overrides` entry that raises `minimatch`, a dependency of the
NestJS CLI and ESLint, to 11.0.10 or later. The version that the NestJS CLI selects on its own
carries two high-severity `npm audit` advisories, and the override removes them without
downgrading the CLI.

`scripts/check.sh` runs every check in a fixed order, and the CI workflow calls the same script
instead of listing the checks again. gitleaks (secret scan) and lychee (link check) run from Docker
images pinned to a version, so the PC and CI use the same tool versions. The CI workflow pins each
GitHub Action to a commit SHA, so a moved release tag cannot change the code that CI runs.

## Consequences

- A change to a contract and to both of its sides fits in one pull request, and one CI run checks
  all of them together.
- CI runs every check on every change. When the Python and Terraform parts are added, their checks
  join `scripts/check.sh`, and the CI time grows with them.
- Running `scripts/check.sh` on a PC requires Docker as well as Node.js.
- The API code follows ESM rules: relative imports end in `.js`, and mocks in tests use `vi.fn()`.
