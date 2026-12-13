# ADR 0031: Weekly summary writer - the Anthropic API through its SDK, behind an interface

English | [한국어](0031-weekly-summary-writer.ko.md)

- Status: Accepted
- Date: 2026-12-13

## Context

The weekly summary writer turns the values of one risk prediction
([ADR 0023](0023-risk-predictions-and-reasons.md)) into one or two sentences for the tutor, with a
model that an LLM provider serves over an HTTP API. A call to that API costs
money, needs a network connection and an API key, and can fail on its own. If the summary job called
the API directly, every test would need the network and a key, and a change of provider would
change the job. The writer has to meet these conditions:

1. Tests run without a network connection and without cost.
2. A change of LLM provider changes the writer only, not the job that stores the summaries.
3. The API key is kept out of the repository and out of the container image.
4. When no API key is set, every other part of the service runs as before.
5. The writer does not build its own timeouts, retries and response types.

## Decision

The writer is an interface, `WeeklySummaryWriter`, whose implementation calls the **Anthropic
Messages API through Anthropic's official TypeScript SDK**. The model is a setting whose default is
Claude Haiku 5.5, the provider's lowest-cost model. Tests use a fake implementation. The following
table compares this choice with the other ways that were considered against conditions 1 to 5; only
the SDK behind an interface meets all five.

| Condition | SDK behind an interface (chosen) | HTTP requests behind an interface | SDK called in the job | A model run on the instance |
| --- | --- | --- | --- | --- |
| 1. Tests without network or cost | Yes | Yes | Partly: every test needs a mock of the SDK module | Yes |
| 2. Provider change in the writer only | Yes | Yes | No: the job changes | Yes |
| 3. Key outside the repository and image | Yes | Yes | Yes | Yes: no key |
| 4. Runs without a key | Yes | Yes | Yes | Yes |
| 5. No own timeouts, retries or types | Yes: the SDK has them | No: the writer builds them | Yes | No: the writer builds them for the local model server |

A model run on the instance also needs more memory than the runtime instance's default type has
(`c7i-flex.large` by [ADR 0010](0010-runtime-host-and-access.md), with 4 GiB of memory) and a model
download each time the runtime layer is created.

The worker reads the key from the setting `ANTHROPIC_API_KEY`, an environment variable or a line
in the git-ignored `.env` file. Without the key, the worker does not process the summary queue
([ADR 0032](0032-weekly-summary-job.md)).

## Consequences

- Another provider needs a second implementation of `WeeklySummaryWriter` and a setting that picks
  it. The summary job, the summary contract ([ADR 0033](0033-weekly-summary-contract.md)) and the
  storage stay as they are.
- The deployment on AWS has no API key, so its tutor list shows no summaries. Summaries are written
  in the local stack after the key is put in `.env`.
- Every summary costs one provider call, and [ADR 0032](0032-weekly-summary-job.md) bounds the
  number of calls per prediction run.
- A model can write a number that is not in its input. The summary contract checks the form of a
  response, not its facts, so the tutor list marks each summary as written by an LLM
  ([ADR 0034](0034-weekly-summary-storage.md)).
