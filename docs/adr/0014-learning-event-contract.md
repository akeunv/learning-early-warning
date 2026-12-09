# ADR 0014: Learning event contract - a JSON Schema file checked with Ajv

English | [한국어](0014-learning-event-contract.ko.md)

- Status: Accepted
- Date: 2026-12-09

## Context

The learning event contract is the agreement on what one learning event looks like: its fields,
their values, and how a new version is introduced. Three parts of the system rely on it: the clients
that send events, the API that accepts them, and the worker process (the worker below) that stores
them. If the API and the worker checked events against different definitions, the worker could
reject an event that the API had accepted and answered with 202. The client would then take the
event as delivered, while the event is never stored in MongoDB. The way the contract is written and
checked has to meet these conditions:

1. The contract is a file that people and programs outside the TypeScript code can read, such as a
   client written in another language.
2. The API and the worker check events against the same definition, so there is no second copy that
   can drift.
3. Example events that belong to the contract are checked in the tests, so a change to the contract
   shows up as a failing test.
4. The API accepts JSON request bodies, as its other endpoints do.

## Decision

The contract is the JSON Schema file `contracts/learning-event/v1.schema.json`, and the API and the
worker check events against it with Ajv. JSON Schema is a standard format for describing JSON data,
and Ajv is a JavaScript library that turns a JSON Schema into a checking function. The following
table compares this choice with the other ways that were considered against conditions 1 to 4.

| Condition | JSON Schema with Ajv (chosen) | class-validator class | Zod schema | Protocol Buffers |
| --- | --- | --- | --- | --- |
| 1. Readable outside TypeScript | Yes | No: a TypeScript class | No: TypeScript code | Yes |
| 2. One definition for API and worker | Yes | Yes | Yes | Yes |
| 3. Example files checked in tests | Yes | Yes, through a conversion | Yes | Yes, through a conversion |
| 4. JSON request bodies | Yes | Yes | Yes | No: a binary format, or a JSON mapping next to it |

Version 1 of the contract defines an event as a JSON object with exactly these six fields; an event
with any other field is rejected.

| Field | Value |
| --- | --- |
| `eventId` | A UUID that the client makes for each event ([ADR 0012](0012-learning-event-idempotency.md)) |
| `eventType` | What the learner did. Version 1 has one value, `material_viewed`: the learner opened a learning material once |
| `learnerId` | The UUID of the learner |
| `materialId` | The UUID of the learning material |
| `occurredAt` | When the event happened, as an RFC 3339 date and time with a time zone offset, such as `2026-03-01T18:30:00+09:00` |
| `schemaVersion` | Always `1` in this file |

Ajv checks the UUID and date and time formats through the `ajv-formats` library. A change that would
reject an event that version 1 accepts goes into a new file with a new version number.

The folder `contracts/learning-event/examples` holds valid and invalid example events. The unit
tests check that the API's check accepts every valid example and rejects every invalid one with the
field that is wrong. For `POST /learning-events`, the API reports each invalid field in the problem
details of [ADR 0005](0005-api-error-responses.md), named with the event's position in the request,
such as `events.1.occurredAt`. The worker checks each job again before it stores the event
([ADR 0013](0013-learning-event-retries.md)).

## Consequences

- The contract lives in one file that a client developer can read without reading the API code.
- The API checks request bodies in two ways. `POST /learning-events` checks its body against the
  JSON Schema file with Ajv, while the other endpoints declare their rules as decorators on
  TypeScript classes, which class-validator checks. Both report errors in the same problem details
  format.
- The image of the API contains the `contracts` folder, because the API and the worker read the
  schema file when they start.
