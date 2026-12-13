# ADR 0033: Weekly summary contract - prompt and formats as files, the response checked before storage

English | [한국어](0033-weekly-summary-contract.ko.md)

- Status: Accepted
- Date: 2026-12-13

## Context

The weekly summary contract is the agreement between the summary job and the LLM provider: what the
job sends for one risk prediction and what it accepts back. Without it, a learner's identifiers
could leave the service in a prompt, and text of any form or length could reach a tutor. A change to
the prompt would also show only as a code change, and nobody could tell which summaries an older
prompt wrote. The contract has to meet these conditions:

1. A request holds only aggregate values of one prediction: no learner ID, enrollment ID, name or
   course code.
2. A response is stored only when it passes the output format; no other text reaches a tutor.
3. The prompt and the formats are files reviewed in pull requests, and each stored summary names the
   contract version that produced it.
4. Tests check the contract with example files, without calling the provider.

## Decision

The contract is the folder **`contracts/weekly-summary/`**, which holds the prompt, a JSON Schema of
the input and a JSON Schema of the output. The writer asks the provider for structured output (an
API feature that makes the model answer in a given JSON Schema) in the output format, and the job
**checks every response against the output schema with Ajv** before it stores the summary. The
following table compares this choice with the other ways that were considered against conditions 1
to 4; only the contract files with the Ajv check meet all four.

| Condition | Contract files, structured output, Ajv check (chosen) | Free text with a length check | Prompt in the code | Structured output without a check |
| --- | --- | --- | --- | --- |
| 1. Aggregate values only | Yes: the input schema allows no other field | Yes | Partly: needs a check of the input in the code | Yes |
| 2. Only checked text is stored | Yes | Partly: the length is checked, not the form | Yes | No: the API does not enforce string lengths |
| 3. Reviewed files with a version | Yes | Yes | Partly: a version value has to be kept in the code separately | Yes |
| 4. Tests without the provider | Yes | Yes | Yes | Yes |

The API does not support string-length constraints, so the schema sent to the API is the output
schema without them, and Ajv checks the full output schema, lengths included, on the response. The
input carries the five feature values, one of which is the cutoff day, the risk score and the risk
reasons of [ADR 0023](0023-risk-predictions-and-reasons.md). A change to the prompt or to either
format is a new version of the contract, and the version is stored with each summary
([ADR 0034](0034-weekly-summary-storage.md)).

Tests check that every valid example passes and every invalid example fails each schema, that the
input that the job builds from a prediction passes the input schema, and that the job stores a
summary only for a response that passes the output schema.

## Consequences

- A reviewer reads a prompt change as a diff of `contracts/weekly-summary/`, and a summary written
  by an older prompt is found by its contract version.
- The check covers the form of a response, not its facts: a summary that misreads a number passes,
  which is why the tutor list marks summaries as written by an LLM.
- Structured output compiles the schema on the first request and keeps it for 24 hours, so the first
  call after a change of schema is slower.
- The summaries are in English, the language of the prompt.
