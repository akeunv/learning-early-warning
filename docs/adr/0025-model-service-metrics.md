# ADR 0025: Model service metrics - the Prometheus text format at /metrics

English | [한국어](0025-model-service-metrics.ko.md)

- Status: Accepted
- Date: 2026-12-11

## Context

An operator needs to know how long prediction runs take, how many of them fail and which model
version they ran with. Logs record each run, but counting runs or comparing their durations needs a
tool that parses the logs. The way the model service provides these numbers has to meet these
conditions:

1. It provides the duration of prediction runs, the number of runs by outcome and the number of runs
   and predictions by model version.
2. The numbers come in a format that common monitoring tools read without custom code.
3. No number carries a learner or an enrollment ID.
4. The model service gains one small library at most.

## Decision

The model service provides its metrics at **`GET /metrics` in the Prometheus text format**, using
the `prom-client` library. Prometheus is an open-source monitoring system that reads a service's
metrics address at a fixed interval and stores the values. In this format, each line holds one
value:

```text
risk_prediction_runs_total{model_version="2026-12-10.1",outcome="succeeded"} 12
```

The line starts with the metric name, the braces hold the dimensions that the value is counted by
(the model version and the outcome), and the number at the end is the value. This line means that
12 prediction runs succeeded with model `2026-12-10.1`.

The following table compares this choice with the other ways that were considered against
conditions 1 to 4.

| Condition | Prometheus text format, prom-client (chosen) | OpenTelemetry SDK and exporter | Logs only | A JSON page of the project's own |
| --- | --- | --- | --- | --- |
| 1. Durations, outcomes, versions | Yes | Yes | Yes, after parsing the logs | Yes |
| 2. Read by common tools | Yes | Yes | No: needs log parsing | No: needs custom code to read it |
| 3. No learner IDs | Yes | Yes | Yes | Yes |
| 4. One small library | Yes | No: several packages and a collector | Yes | Yes |

### Metrics

The "Kind" and "Labels" columns of the metrics table below use these terms:

- **Histogram**: a metric that counts how many values fell into each range
- **Counter**: a metric of a running count that only goes up
- **Label**: a key-value pair attached to a metric, such as `outcome="succeeded"`, that splits one
  metric into separate counts, here by outcome

The model service provides these metrics:

| Metric | Kind | Labels | Meaning |
| --- | --- | --- | --- |
| `risk_prediction_run_duration_seconds` | Histogram | `model_version`, `outcome` | How long each prediction run took |
| `risk_prediction_runs_total` | Counter | `model_version`, `outcome` | Prediction runs, with `outcome` `succeeded`, `rejected` (a client error, status 400 to 499) or `failed` (500) |
| `risk_predictions_total` | Counter | `model_version` | Predictions that runs newly inserted into the `risk_prediction` table |

`/metrics` also shows the standard Node.js process metrics of `prom-client`, such as memory use and
event loop delay. The labels of the prediction metrics hold only the model version and the
outcome, so the label values are few, and no value identifies a learner.

## Consequences

- The metrics are kept apart by model version, so an operator can compare the share of failed runs
  or the run durations before and after a model change.
- The counters start from zero when the model service restarts, so a direct read of `/metrics`
  shows only the values since the last restart.
- The docker compose stack (the API, the worker, the model service and others) publishes the model
  service's port on `127.0.0.1` only.
- An operator reads `/metrics` with `curl` on the server that runs the stack to see the current
  values.
