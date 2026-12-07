# ADR 0004: PostgreSQL primary keys and indexes - UUIDv7 keys and foreign key indexes

English | [한국어](0004-primary-keys-and-indexes.ko.md)

- Status: Accepted
- Date: 2026-12-07

## Context

Every table in the API's PostgreSQL database needs a primary key type, and the schema needs a rule
for which columns get an index. The learner API shows the IDs to clients in its paths and
responses. The keys and indexes have to meet these conditions:

1. A client cannot work out the ID of another row from an ID that it has.
2. The key of a new row goes to the end of the primary key index, instead of to a random place in
   it.
3. Joins and lookups by a foreign key column can use an index.
4. An index on a column that is not a foreign key is added only after measurements before and after
   show its effect.

## Decision

Every table has a UUID primary key, which PostgreSQL 18 generates with `uuidv7()`. The following
table compares this key type with the two others that were considered against conditions 1 and 2,
and shows the size of each key.

| | UUIDv7, `uuidv7()` (chosen) | Consecutive integer, `bigint` identity | Random UUID, version 4, `gen_random_uuid()` |
| --- | --- | --- | --- |
| 1. Cannot be guessed | Yes: part of the value is random | No: adding one to an ID gives another row's ID | Yes |
| 2. New key at the end of the index | Yes: values grow in the order they are created | Yes | No: a new key goes to a random place |
| Key size | 16 bytes | 8 bytes | 16 bytes |

A `uuidv7()` value starts with the time it was created, and the rest is random.

PostgreSQL does not create an index on a foreign key column by itself, so the schema declares one
for every foreign key. A foreign key that is the first column of a unique constraint uses the index
of that constraint, and the other foreign keys get an index of their own. Other indexes, such as
those for the tutor queries, are chosen in the query tuning stage, which measures each one before
and after it is added.

## Consequences

- A client cannot find other learners, enrollments or submissions by changing a number in a path.
- New rows go to the end of each primary key index.
- The columns that the learner API looks up by, the learner and the course run, have an index.
- A UUID takes 16 bytes, twice the size of a `bigint`, so the keys and the foreign key indexes are
  larger.
- Anyone who sees an ID can read when the row was created.
- The schema requires PostgreSQL 18 or later, the first version with `uuidv7()`.
