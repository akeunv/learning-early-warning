# ADR 0005: API error responses - RFC 9457 Problem Details

English | [한국어](0005-api-error-responses.ko.md)

- Status: Accepted
- Date: 2026-12-07

## Context

Every endpoint of the API service (`services/api`) returns an error response when a request fails.
Clients of the API and the API's e2e tests read these responses. The format of the error responses
has to meet these conditions:

1. Every error response has the same format, so that a client handles errors with one piece of
   code, whichever endpoint returned the error.
2. When a request fails validation, the response names each field that failed and why, so that
   the client can correct the request.
3. An unexpected error, such as a lost database connection, puts no internal details, such as a
   connection string, into the response.
4. A client can learn the format from a public standard, without a format document of the project's
   own.

## Decision

Every error response uses the Problem Details format of RFC 9457, with the content type
`application/problem+json`. The following table compares this format with the two others that were
considered; only Problem Details meets all four conditions.

| Condition | RFC 9457 Problem Details (chosen) | NestJS default error body | A format of the project's own |
| --- | --- | --- | --- |
| 1. Same format for every error | Yes | Yes | Yes |
| 2. Failed fields named one by one | Yes: the `errors` extension member | No: `message` is a list of sentences such as `"email must be an email"` | Yes |
| 3. No internal details on unexpected errors | Yes | Yes | Yes |
| 4. Format from a public standard | Yes | No: a format of the framework | No |

A global exception filter builds the response body with these members:

| Member | Value |
| --- | --- |
| `type` | `about:blank` |
| `title` | The HTTP status phrase, such as `Not Found` |
| `status` | The HTTP status code |
| `detail` | A sentence about this error, such as which learner was not found |
| `instance` | The request path |
| `errors` | Only when validation fails: one entry for each field, with its validation messages |

For an unexpected error, the filter returns status 500 with a fixed `detail` sentence, and writes
the error message and the stack trace to the log instead of the response.

The NestJS `ValidationPipe` validates request bodies against request classes that carry
class-validator decorators. The pipe also rejects a body with a field that the request class does
not declare. `ParseUUIDPipe` validates the IDs in the path. The learner API returns these status
codes for errors:

| Status | When |
| --- | --- |
| 400 | The request body or an ID in the path fails validation |
| 403 | The learner is not enrolled in the course run, or has unregistered from it |
| 404 | The learner, the course run or the assessment does not exist |
| 409 | The learner is already enrolled in the course run, or has already submitted the assessment |

The service writes enrollments and submissions with `INSERT ... ON CONFLICT`, which returns no row
when the same row already exists; the service answers 409 when no row comes back. A learner who
unregistered can enroll in the same course run again, and the earlier enrollment is restored.

## Consequences

- A client handles every error the same way, by reading `status` and `detail`. The e2e tests check
  the content type and the body of each error case, so a change to the format fails a test.
- A misspelled field in a request body, such as `courseRun` instead of `courseRunId`, returns 400
  with that field in `errors`, instead of being silently ignored.
- The unique constraints in PostgreSQL decide what counts as a duplicate. When two identical
  enrollment requests arrive at the same time, one gets 201 and the other gets 409, and no
  duplicate row is stored.
- RFC 9457 defines `about:blank` as a `type` that adds no meaning beyond the HTTP status, so a
  client tells errors apart only by the status code. The two cases of 409, an existing enrollment
  and an existing submission, differ only in the `detail` sentence.
