# ADR 0013: Learning event ingestion - five attempts with backoff, then the failed set

English | [한국어](0013-learning-event-retries.ko.md)

- Status: Accepted
- Date: 2026-12-09

## Context

Learning event ingestion has to decide what the worker does when it cannot store an event. Most
failures pass on their own, such as MongoDB restarting for a few seconds. Some do not, such as a
wrong password in the settings, and a job whose data breaks the event contract cannot succeed
however often it runs. The retry rules have to meet these conditions:

1. A MongoDB restart of a few seconds needs no person: the events are stored after it.
2. An event that still cannot be stored after the retries is kept with the reason of the last
   failure, not dropped.
3. A job that breaks the event contract is not retried, because a retry cannot fix it.
4. After fixing the cause, an operator sends every kept event back to the queue with one command.
5. A kept event stays in one place with its data, reason and number of attempts.

## Decision

The worker tries each job up to 5 times with exponential backoff that starts at 1 second, and a job
that fails all 5 attempts stays in BullMQ's failed set, which serves as the failed queue. The
following table compares this choice with the other ways that were considered against conditions 1
to 5.

| Condition | 5 attempts, then the failed set (chosen) | Retry without a limit | No retry | A separate dead-letter queue |
| --- | --- | --- | --- | --- |
| 1. Survives a short restart | Yes | Yes | No | Yes |
| 2. Keeps what still fails | Yes | No: the job never ends, and nothing shows the fault | Yes | Yes |
| 3. No retry for a contract break | Yes | Needs the same rule | Yes | Yes |
| 4. One command to send back | Yes | Not needed | Yes | Yes |
| 5. One place with the reason | Yes: BullMQ keeps reason and attempts on the job | Yes | Yes | No: code copies each job into a second queue |

The waits between the 5 attempts are 1, 2, 4 and 8 seconds, so the worker gives up on an event
about 15 seconds after the first failure. When a job's data breaks the event contract
([ADR 0014](0014-learning-event-contract.md)), the worker throws BullMQ's `UnrecoverableError`, an
error that tells BullMQ not to try again, and BullMQ moves the job to the failed set after the first
attempt. BullMQ removes no failed job on its own. The command
`node dist/cli/retry-failed-events.js` moves every failed job back to the queue with its attempts
counted from zero, and prints how many it moved.

## Consequences

- Short MongoDB outages cost a delay of up to about 15 seconds per event, not lost events.
- An outage longer than about 15 seconds moves events to the failed set, and they wait there until
  an operator runs the retry command. The events are not lost, but they are late.
- Failed jobs stay in Redis until someone sends them back, so a fault that nobody notices makes the
  failed set grow.
- A job that breaks the contract also comes back with the retry command and fails again at once.
  Such a job points to a fault in the API's check, because the API checks every event before it adds
  a job.
