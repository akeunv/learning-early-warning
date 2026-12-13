# ADR 0034: Weekly summary storage - a table keyed by risk prediction, shown in the tutor list

English | [한국어](0034-weekly-summary-storage.ko.md)

- Status: Accepted
- Date: 2026-12-13

## Context

Weekly summary storage keeps the summaries that the summary job writes
([ADR 0032](0032-weekly-summary-job.md)) and gives them to the at-risk learner API
([ADR 0026](0026-at-risk-learner-api.md)). The list shows the latest prediction run of a course run,
and a run again with another model version or cutoff date replaces it
([ADR 0024](0024-model-loading-and-rollback.md)). If a summary were tied to the learner instead of
to the prediction, the list could show last week's text beside this week's score. The storage has to
meet these conditions:

1. A summary belongs to exactly one risk prediction, so the list never shows a summary of another
   run.
2. A tutor gets the list and its summaries in one request, and the list stays one query that reads
   the run's rows in list order ([ADR 0027](0027-at-risk-learner-query-index.md)).
3. A learner without a summary stays on the list.
4. The response marks each summary as written by an LLM and names the model, because the provider's
   commercial terms require telling users that factual claims in outputs must be checked before they
   are relied upon.
5. A risk prediction row is not changed after the model service writes it
   ([ADR 0023](0023-risk-predictions-and-reasons.md)).

## Decision

Summaries are stored in a **`weekly_summary` table with at most one row per risk prediction**, and
the list query left-joins it. The following table compares this choice with the other ways that were
considered against conditions 1 to 5; only the table keyed by prediction meets all five.

| Condition | Table keyed by prediction (chosen) | Column on `risk_prediction` | Document in MongoDB | Separate summary endpoint | Summary tied to the learner |
| --- | --- | --- | --- | --- | --- |
| 1. One prediction per summary | Yes | Yes | Yes | Yes | No: last run's summary beside the new score |
| 2. One request, one query | Yes | Yes | No: a second database to read | No: a second request | Yes |
| 3. Learners without a summary listed | Yes: left join | Yes | Yes | Yes | Yes |
| 4. Marked as LLM text with the model | Yes | Yes | Yes | Yes | Yes |
| 5. Prediction rows unchanged | Yes | No: the worker updates rows of the model service | Yes | Yes | Yes |

A unique foreign key on the prediction ID gives each prediction at most one summary, and its index
serves the join. Each row also holds the model, for condition 4, and the
contract version that [ADR 0033](0033-weekly-summary-contract.md) requires.

Each learner in the response gains the field `weeklySummary`: `null` when there is no summary,
otherwise the text, the model and a mark that an LLM wrote it. The endpoint table in
[Build and run](../../README.md#build-and-run) of the README describes the fields.

## Consequences

- A tutor sees only summaries of the predictions on the list; after a rollback and a run again, the
  learners have no summary until the job of the new run writes one.
- The response of [ADR 0026](0026-at-risk-learner-api.md) gains a field. A client that ignores
  unknown fields needs no change.
- The join makes the query read, by index, one summary row per listed learner (at most `limit`). The
  [At-risk learner query measurement](../measurements/at-risk-query.md) is run again with the join
  before the change is merged.
- Summaries of earlier runs stay in the table with their predictions, so the table grows by at most
  the configured number of rows per run.
