# ADR 0002: PostgreSQL access library for the API - Drizzle ORM

English | [한국어](0002-data-access-library.ko.md)

- Status: Accepted
- Date: 2026-12-07

## Context

The API service (`services/api`) stores its domain data in PostgreSQL: courses, course runs,
learners, enrollments, materials, assessments and submissions. The service needs a library that
defines this schema in code and builds the queries against it. The library has to meet these
conditions:

1. A developer can tell from the code which SQL statement the code sends.
2. In the query tuning stage, a SQL statement measured with `EXPLAIN ANALYZE` leads straight back
   to the code that built it.
3. The library loads from ECMAScript modules (ESM), because the API code is written as ESM
   (ADR 0001).
4. A pull request reviewer reads every schema change as a SQL file before any database applies it.

## Decision

The API uses Drizzle ORM with the node-postgres (`pg`) driver. The following table compares Drizzle
ORM with the two other libraries that were considered; only Drizzle ORM meets all four conditions.

| Condition | Drizzle ORM (chosen) | Prisma | TypeORM |
| --- | --- | --- | --- |
| 1. SQL visible in the code | Yes: the query builder methods map onto SQL clauses | No: queries use model methods such as `findMany` with `include` | Yes: the query builder |
| 2. Tuning result leads back to the code | Yes | No | Yes |
| 3. Loads from ESM | Yes | Yes | Yes |
| 4. Schema changes as SQL files | Yes: drizzle-kit writes SQL files | Yes: `migration.sql` files | No: a TypeScript class that holds the SQL as strings |

The tables are declared in TypeScript in `services/api/src/database/schema.ts`. The service code
builds its queries with Drizzle's query builder, whose methods map one to one onto SQL clauses, such
as `.where()` onto `WHERE` and `.orderBy()` onto `ORDER BY`.

A schema change goes through these steps:

1. The developer changes `schema.ts`.
2. drizzle-kit compares the schema with the previous one and writes the difference as a new
   numbered SQL file in `services/api/drizzle/`.
3. The SQL file goes into the same pull request as the code, and the reviewer reads the change as
   SQL there.
4. The migrate command runs the SQL file against each database, as
   [ADR 0003](0003-schema-migrations.md) describes.

## Consequences

- The query builder calls read like the SQL that `EXPLAIN ANALYZE` measures, so a tuning result
  leads straight back to the code that sent the query.
- The reviewer sees every schema change as SQL in the pull request.
- The TypeScript types of the rows come from `schema.ts`, so the type check (`tsc`) finds every
  place where the service code no longer matches the schema. When a column is renamed, for example,
  each place that still uses the old name shows up before the tests run.
- Drizzle ORM also has a relational query API (`db.query`) that loads related rows together, but the
  service code does not use it, to keep condition 1. A query that needs rows from several tables
  writes each JOIN clause with `innerJoin()` or `leftJoin()`, which makes that code longer.
- Drizzle ORM has not reached version 1.0, and its API can change between versions. The lock file
  fixes the version, and an upgrade goes in a pull request of its own.
