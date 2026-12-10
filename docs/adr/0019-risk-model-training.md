# ADR 0019: Risk model training - weekly snapshots, with withdrawal or failure as the outcome

English | [한국어](0019-risk-model-training.ko.md)

- Status: Accepted
- Date: 2026-12-10

## Context

The risk model gives each learner a risk score from 0 to 1, and the tutor's list of at-risk learners
is ordered by that score. The model is built in the training step and used in the model service, and
the two cover different ranges of activity.

- **Model service**: Will predict each week while a course run, one offering of a course from a set
  start date, is in progress. It has only the activity counted up to the moment of prediction.
- **Training step**: Learns the model from the Open University Learning Analytics Dataset (OULAD),
  in which each learner's final result is known. OULAD records course runs that have ended, so it
  holds each learner's activity up to the end of the course run.

Because of this difference, if the features in the training data held activity from after the moment
of prediction, the model would learn from information that the model service does not have at the
moment of prediction. Its measured quality would then be higher than its real quality, and the
model would be overestimated. The training data, the outcome and the evaluation therefore have
to meet these conditions:

1. The training examples are taken at the same kind of moment as the model service's weekly
   predictions.
2. No feature uses activity from on or after the moment of prediction.
3. Every feature can be computed from the model service's own data alone: the `daily_activity`
   table, the enrollment and the start date of the course run.
4. The evaluation measures the model on course runs that started after the course runs it was
   trained on.

## Decision

### Examples and outcome

The training step builds one example for each learner at each **weekly snapshot day**, the days 7,
14, and so on up to 70 after the start of the course run. The outcome of each example is **whether
the learner withdrew from or failed** the course run.

The following table compares this choice with the other ways that were considered against conditions
1 to 4.

| Condition | Weekly snapshots, withdrawal or failure (chosen) | One snapshot on day 28 | Weekly snapshots, withdrawal only |
| --- | --- | --- | --- |
| 1. Same moment as the weekly predictions | Yes | No: one week only | Yes |
| 2. No activity from on or after the moment | Yes | Yes | Yes |
| 3. Features from the model service's data | Yes | Yes | Yes |
| 4. Evaluated on later course runs | Yes | Yes | Yes |

The "withdrawal only" way meets all four conditions too. However, it gives learners who stay to the
end and fail the same outcome, 0, as learners who pass. Those learners need a tutor's help as well,
so this way is not chosen.

### Input data

The training step reads three OULAD tables from the `curated` folder
([ADR 0018](0018-oulad-ingestion.md)). An example belongs to one learner in one course run, the
OULAD columns `code_module`, `code_presentation` and `id_student`, at one snapshot day `d`.

| OULAD table | Columns read | Use |
| --- | --- | --- |
| `studentInfo` | `final_result` | The outcome: `Withdrawn` and `Fail` are 1, `Pass` and `Distinction` are 0 |
| `studentRegistration` | `date_registration`, `date_unregistration` | Choosing the learners who get an example at each snapshot day (list below) |
| `studentVle` | `date`, `sum_click` | Computing the features (next section) |

These learners have no example for snapshot day `d`:

- A learner who unregistered before day `d`
- A learner who registered after day `d`
- A learner with no registration day

### Features

The model has five features. Clicks from before the start of the course run, which OULAD records
with negative days, count as clicks on day 0.

| Feature | Meaning | Value |
| --- | --- | --- |
| `days_since_start` | Days from the start date of the course run to the snapshot day | The snapshot day `d` (7, 14, …, 70) |
| `click_count_total` | Clicks so far | Clicks from day 0 to day `d - 1` |
| `active_day_count` | Active days so far | Days from day 0 to day `d - 1` with at least one click |
| `click_count_last_7_days` | Clicks in the last week | Clicks on days `d - 7` to `d - 1` |
| `days_since_last_activity` | Days since the last activity | `d` minus the last day with a click, or `d` when there is no click |

### Preprocessing and model

- **Transform**: The three count features (`click_count_total`, `active_day_count`,
  `click_count_last_7_days`) are transformed with `log1p`, the natural logarithm of one plus the
  count, so that a few learners with thousands of clicks do not decide the coefficients.
- **Standardization**: For all five features, the training step subtracts the feature's mean over
  the training examples and divides by its standard deviation. The features then share one scale.
- **Model**: The model is a logistic regression from scikit-learn with its default settings: an L2
  penalty with strength `C = 1.0`, fitted by the lbfgs (Limited-memory
  Broyden–Fletcher–Goldfarb–Shanno) solver.

### Training and evaluation

Training and evaluation split the course runs by the OULAD presentation code
(`code_presentation`). The presentation code is made of the four-digit year in which a course run
started and a letter for the month in which it started, B for February and J for October. For
example, `2014J` is a course run that started in
October 2014.

- **Training**: The examples from the course runs of all courses with the presentation code
  `2013B`, `2013J` or `2014B`.
- **Evaluation**: The examples from the course runs of all courses with the presentation code
  `2014J`.
- **Report**: The training step writes the evaluation results, for each snapshot day and for all
  snapshot days together, to `metrics.json` next to the model file. The results are the following
  two metrics, and both lie between 0 and 1. The higher a metric, the more examples of withdrawal or
  failure gather at the top of the list ordered by score.
  - ROC AUC: the probability that, of one randomly chosen example of withdrawal or failure (outcome
    1) and one randomly chosen example of a pass (outcome 0), the first has the higher score
  - PR AUC: when examples are taken in order of score from the highest, the share of examples of
    withdrawal or failure among those taken, averaged over the whole range of examples taken
- **Saving**: The model that is evaluated is the model that is written. It is not refitted with the
  evaluation course runs (`2014J`) added.

## Consequences

- The model is trained on snapshot days up to day 70 (ten weeks), so the model service has to decide
  separately how it predicts after day 70.
- One learner has up to ten examples in one course run, one for each snapshot day, so these
  examples are not independent. The split by course run, however, keeps all examples of one course
  run on the same side, training or evaluation. The examples of one learner from one course run are
  therefore never split between training and evaluation.
- The model service computes the features from calendar dates: it counts the days from the start
  date of the course run to each `daily_activity` date.
