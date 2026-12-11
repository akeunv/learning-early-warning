# ADR 0021: Model service - a separate process from the API image

English | [한국어](0021-model-service-process.ko.md)

- Status: Accepted
- Date: 2026-12-11

## Context

The model service is the program that turns learning activity into risk scores. It works in this
order:

1. It loads the model file that the training step wrote ([ADR 0020](0020-risk-model-contract.md)).
2. It computes the features of each enrolled learner, the five input values in
   [Features](0019-risk-model-training.md#features) of ADR 0019, from the `daily_activity` table in
   PostgreSQL.
3. It computes the risk scores and records them.

A prediction run covers every learner of a course run at once, so one run reads and computes the
activity of thousands of learners. The way the model service runs has to meet these conditions:

1. A prediction run does not slow down the API's responses, and the model service can be restarted
   or scaled without the API. Node.js runs a process's JavaScript on one thread, so a prediction
   computed inside the API process makes the API's requests wait.
2. The model service computes risk scores without depending on a training library such as
   scikit-learn (condition 3 of [ADR 0020](0020-risk-model-contract.md)).
3. The model service adds no second container image and no second toolchain to build, scan and
   publish.
4. The model service's score computation is tested against the same example scores as the training
   step, which is written in Python.

## Decision

The model service is a **separate process from the API image**, written in TypeScript with NestJS.

- **Start command**: it starts with `node dist/model-service.js` instead of `node dist/main.js`,
  the start command of the API server.
- **Where it runs**: it runs as the `model` service of the docker compose stack.

The worker process already runs the same way ([ADR 0016](0016-worker-process.md)).

The following table compares this choice with the other ways that were considered against
conditions 1 to 4.

| Condition | API image, separate process (chosen) | Module in the API process | Python service, own image | TypeScript package, own image |
| --- | --- | --- | --- | --- |
| 1. API responses unaffected | Yes | No: both share one thread | Yes | Yes |
| 2. Scores without a training library | Yes | Yes | Yes | Yes |
| 3. No second image or toolchain | Yes | Yes | No: a second, Python image and a Python web toolchain | No: a second image |
| 4. Same example scores as training | Yes | Yes | Yes | Yes |

### Routes and shared code

The model service is built as a NestJS module of its own, and it serves only the endpoints of
the prediction runs ([ADR 0022](0022-prediction-runs.md)), the health checks
([ADR 0024](0024-model-loading-and-rollback.md)) and the metrics
([ADR 0025](0025-model-service-metrics.md)). It reuses the API's database schema, settings code and
error format ([ADR 0005](0005-api-error-responses.md)) instead of making its own.

## Consequences

- Predictions are computed in the model service's process, so even a long run does not hold up
  the API's request handling. The API does share the server's CPU and memory, and the PostgreSQL
  where the feature query runs, so its responses can slow down while the load is high.
- The stack gains one container. The API, the worker and the model service share one build, one
  image scan and one image tag, so they always run the same version of the code. The model version
  is a setting, so a different model needs no new image.
- The score computation exists in two places, in Python for training and in TypeScript for the model
  service. Both are tested against the same example scores, so a difference between the two fails a
  test at once.
