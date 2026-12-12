# ADR 0030: Operator API - read-only status endpoints

English | [한국어](0030-operator-api.ko.md)

- Status: Accepted
- Date: 2026-12-12

## Context

Checking the state of the running service has these problems:

- Each state needs a different tool. The model version is checked in the log and `/metrics` (ADR
  0025's [Metrics](0025-model-service-metrics.md#metrics)), the queue state with `redis-cli`, and
  the aggregation and prediction runs with `psql`.
- On AWS, every check needs a shell on the runtime instance.

The service therefore needs operator API endpoints that return the model version and the state of
the learning event queue, the nightly aggregations and the prediction runs.

The endpoints have to meet these conditions:

1. One HTTP request returns each state.
2. It adds no call between processes.
3. It does not change the service's state (read-only).

## Decision

The API and the model service each serve the state that they access as **read-only endpoints under
`/operator`**.

The following table compares the considered methods against the conditions.

| Condition | Endpoints in each process (chosen) | Combined API endpoint | `/metrics` only | CLI in the containers |
| --- | --- | --- | --- | --- |
| 1. One request per state | Yes | Yes | Partly: needs `/metrics` in the API with gauge metrics for the queue length and the last runs; the recent run lists are not served as metrics | No: needs a shell |
| 2. No call between processes | Yes | No: the API calls the model service | Yes | Yes |
| 3. Read-only | Yes | Yes | Yes | No: can change data |

Each endpoint serves the following state; the [Operator API](../../README.md#operator-api) section
of the README describes the paths and response fields.

| Endpoint | State served |
| --- | --- |
| API ingestion state | The job counts of the learning event queue by state, the recent nightly aggregation runs and whether each succeeded. When Redis fails, the whole response, the aggregation runs included, is `503 Service Unavailable` (ADR 0011's [Decision](0011-learning-event-queue.md#decision)) |
| API prediction state | The recent prediction runs of all course runs, latest end first, and their model versions |
| Model service state | The loaded model's version, training time and feature list (ADR 0024's [Start](0024-model-loading-and-rollback.md#start)) |

Each environment reaches the endpoints as follows (ADR 0010's
[Decision](0010-runtime-host-and-access.md#decision)).

| Environment | Access |
| --- | --- |
| Local | Direct requests to the ports that the server binds on `127.0.0.1` |
| AWS | Requests to the same ports through Session Manager port forwarding |

## Consequences

- Comparing the loaded model version with the recent prediction runs' model versions confirms a
  model change or a rollback.
- Before the runtime layer is deleted, the API ingestion state is checked for an empty queue
  (ADR 0028's [Consequences](0028-data-volume.md#consequences)).
- The operator API returns the current state and recent runs; cumulative metrics are read from
  `/metrics`.
- The operator API has no authentication. Access is limited by the server's `127.0.0.1` binding and
  by the Session Manager permissions (ADR 0010's
  [Consequences](0010-runtime-host-and-access.md#consequences)).
