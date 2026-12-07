# ADR 0003: PostgreSQL schema migrations - a separate command before the API starts

English | [한국어](0003-schema-migrations.ko.md)

- Status: Accepted
- Date: 2026-12-07

## Context

The schema of the API's PostgreSQL database changes through numbered SQL files in the repository
([ADR 0002](0002-data-access-library.md)). Something has to run these files against each database
before the API uses that database. The way of running them has to meet these conditions:

1. The databases that the tests create, the database of the local docker compose stack and the
   database of the AWS trial deployment all get the same SQL files through the same code.
2. When several API instances start at the same time, each migration still runs only once.
3. When a migration fails, the API does not start on the old schema.
4. Every change that reaches a database is in a SQL file in the repository.

## Decision

A migrate command that runs apart from the API runs the migrations. The following table compares it
with the two other ways that were considered; only the separate command meets all four conditions.

| Condition | Separate migrate command (chosen) | Migrations when the API starts | `drizzle-kit push` |
| --- | --- | --- | --- |
| 1. Same files, same code everywhere | Yes | Yes | No: it writes no SQL files |
| 2. Runs once with several instances | Yes: the command runs once | No: each instance runs the migrations, and the migrator takes no lock | Yes: a person runs it once |
| 3. API does not start on a failed migration | Yes: the API starts only after the command succeeds | Yes | No: it is not tied to the API's start |
| 4. Every change is in a SQL file | Yes | Yes | No: it applies the difference between the code and the database directly |

The migrate command (`dist/cli/migrate.js`) looks up the last file that the database has recorded
in the table `drizzle.__drizzle_migrations`. It runs the SQL statements of each newer file and adds
a row for each file to that table, all in one transaction. A file therefore runs only once, and
when one statement fails, none of that run's changes stay in the database. The API code has no path
that runs migrations; only the migrate command changes the schema.

In the docker compose stack, the `migrate` service runs this command once after PostgreSQL is
healthy, and then exits. The `api` service starts only after `migrate` has finished successfully.
In the integration and e2e tests, each test file creates a database of its own and runs the
migrations with the same code as the migrate command. These databases live in PostgreSQL containers
that Testcontainers starts, one for each kind of test.

## Consequences

- Every database runs the same SQL files in the same order, so a migration that passes the tests
  runs the same way locally and on AWS.
- In the docker compose stack, a failed migration stops the `api` service from starting, and the
  `migrate` service's log shows the error.
- Each deployment has one more step: the migrate command runs before the new API starts. The AWS
  trial deployment has to keep this order.
- While the migration runs, an API that is already running works on the new schema. A change that
  drops or renames a column therefore goes out in steps that the running API can work with.
- Running the integration and e2e tests requires Docker.
