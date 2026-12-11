# ADR 0023: Risk prediction records - each learner's risk score and risk reasons

English | [한국어](0023-risk-predictions-and-reasons.ko.md)

- Status: Accepted
- Date: 2026-12-11

## Context

The model service records risk predictions in PostgreSQL: the risk score computed for each learner
and what it is based on. The tutor API reads these records to show the tutor a list. A risk score
alone tells the tutor whom to look at first, but not why the learner is at risk. To decide how to
help a learner, the tutor needs the reason as well. The record of a prediction has to meet these
conditions:

1. Each risk score can be traced to the model version and the feature values that produced it
   (the model's five input values, [Features](0019-risk-model-training.md#features) in ADR 0019).
2. A risk reason is expressed in terms of the learner's activity, such as 16 days since the last
   activity.
3. The risk reasons include only features that actually raised that learner's risk score, so that
   the reasons agree with the model's computation.
4. The tutor API builds the list from the recorded predictions alone. It needs no model file and
   does not compute risk scores again.

## Decision

The model service writes one row per enrollment, cutoff date and model version to the
`risk_prediction` table. The
row holds the risk score, the five feature values and up to two **risk reasons**: the features that
raised the risk score the most.

The following table compares this choice with the other ways that were considered against
conditions 1 to 4.

| Condition | Row with features and risk reasons (chosen) | Fixed rules, such as "no activity for 14 days" | Row with features only |
| --- | --- | --- | --- |
| 1. Traceable to model version and feature values | Yes | Yes | Yes |
| 2. Reasons in terms of the learner's activity | Yes | Yes | Yes |
| 3. Only features that raised the risk score | Yes | No: a rule can name a feature that lowered the risk score | Yes |
| 4. Recorded values only, no model file | Yes | Yes | No: the tutor API needs the model file to compute the risk reasons |

### The `risk_prediction` table

One row is one prediction for one enrollment. The main columns are:

| Column | Meaning |
| --- | --- |
| `enrollment_id` | The enrollment |
| `as_of_date` | The cutoff date ([ADR 0022](0022-prediction-runs.md)) |
| `model_version` | The model version |
| `risk_score` | The risk score |
| `features` | The feature values |
| `risk_reasons` | The risk reasons |
| `predicted_at` | When the row was written |
| `learner_id`, `course_run_id` | The learner and the course run, stored again so that the tutor's list is built without reading the enrollment table |

A unique constraint on the three columns `enrollment_id`, `as_of_date` and `model_version` keeps
one prediction per enrollment, cutoff date and model version.

### Risk reasons

The risk score comes from the sum of the intercept and one term per feature
([ADR 0020](0020-risk-model-contract.md)). The term that each feature adds is the feature's
**contribution**:

```text
contribution = coefficient × (transformed value − mean) / standard deviation
```

A positive contribution means that the feature raises the learner's risk score above that of a
learner whose features are all at the training mean.

The risk reasons are the two features with the largest positive contributions, largest first. Two
more rules apply when the reasons are chosen:

- `days_since_start`, the days since the start of the course run, is never a risk reason, because
  it describes how far the course run has gone rather than the learner's activity.
- A learner with no feature of positive contribution has no risk reasons, and the array is empty.

Each risk reason holds the feature name and the learner's value of that feature:

```json
[
  { "feature": "days_since_last_activity", "value": 16 },
  { "feature": "click_count_last_7_days", "value": 0 }
]
```

The example reads "16 days have passed since the last activity, and there were no clicks in the last
7 days".

## Consequences

- A tutor sees each learner's risk score together with the activity that raised it.
- An engineer can recompute a risk score from the row's feature values and the model file of the
  row's model version, and so check the recorded value.
- The risk reasons show which features weigh most in a learner's risk score in this linear model.
  They describe the model's computation, not the cause of the learner's situation.
- A model with other features changes the feature names that can appear as risk reasons. The risk
  reasons are stored with the model version, so the rows of an older model keep their reasons.
- `learner_id` and `course_run_id` are also stored in the `risk_prediction` table. The model
  service copies them from the enrollment table as they are, so the two values always match.
