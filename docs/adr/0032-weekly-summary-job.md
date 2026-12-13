# ADR 0032: Weekly summary job - one queued job per prediction run, run by the worker

English | [한국어](0032-weekly-summary-job.ko.md)

- Status: Accepted
- Date: 2026-12-13

## Context

The weekly summary job writes the summaries of the at-risk learners of one prediction run. A
prediction run ([ADR 0022](0022-prediction-runs.md)) records the predictions of a whole course run
in one request to the model service, while each summary needs one call to the LLM provider
([ADR 0031](0031-weekly-summary-writer.md)). Such a call takes a second or more and can fail on its
own, for example on a rate limit. If the run waited for these calls, a slow or failing provider
would delay or fail the predictions themselves. The job has to meet these conditions:

1. A prediction run neither waits for the LLM provider nor fails because of it.
2. The summaries of a run start without a person.
3. Running the job again for the same run calls the provider only for predictions without a
   summary.
4. The upper bound of provider calls per run and the rule that picks the learners to summarize are
   in the settings.
5. A short provider failure is retried; a response that cannot become a summary is not.

## Decision

After the model service commits a prediction run, it **adds one job for that run to the BullMQ
queue `weekly-summary`** with the run record's ID as the job ID, and the worker
([ADR 0016](0016-worker-process.md)) writes the summaries. The following table compares this choice
with the other ways that were considered against conditions 1 to 5; only the job added after the run
meets all five.

| Condition | Job added after the run (chosen) | Written when the tutor asks | Worker looks for runs on a schedule | Written in the prediction run |
| --- | --- | --- | --- | --- |
| 1. Run independent of the provider | Yes | Yes | Yes | No: the request waits for every call |
| 2. Starts without a person | Yes | Yes | Partly: after the next scheduled check | Yes |
| 3. No second call for a summary | Yes | No: needs stored summaries | Yes | Yes |
| 4. Bounded calls and a set rule per run | Yes | No: calls grow with the requests, unless summaries are stored | Yes | Yes |
| 5. Retries only what can pass | Yes | Yes | Yes | Yes |

The job reads the run's predictions at or above the default risk threshold of the tutor list
([ADR 0026](0026-at-risk-learner-api.md)), highest first, up to the number in the settings, and
skips those that already have a summary. A provider call that still fails after the SDK's own
retries fails the job, and BullMQ runs it again after a backoff; summaries stored by the first
attempt are skipped. A refusal, or a response that breaks the summary contract
([ADR 0033](0033-weekly-summary-contract.md)), is logged and leaves that one learner without a
summary, because a second call costs as much and is likely to end the same way.

When Redis does not answer, the prediction run still succeeds and the model service logs a warning.

## Consequences

- A tutor sees a run's predictions at once and its summaries a second or more per learner later.
- Only learners at or above the default threshold and within the number in the settings get a
  summary, so a list requested with a lower `minRiskScore` or a larger `limit` mixes in learners
  without one.
- A refused or malformed response is still paid for, and that learner gets a summary only when an
  operator adds the job again with `node dist/cli/summarize.js --prediction-run <id>`. A job that is
  still in the queue is not added twice, because the job ID is the run record's ID.
- The model service gains a Redis connection to add jobs. A prediction run still succeeds when Redis
  is down.
- Without an API key the worker leaves the jobs in the queue. On AWS they are lost when the runtime
  layer is deleted (the data layer keeps no Redis data, [ADR 0028](0028-data-volume.md)).
