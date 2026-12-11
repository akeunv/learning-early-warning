# ADR 0024: Model loading and rollback - the version chosen by a setting, checked at start

English | [한국어](0024-model-loading-and-rollback.ko.md)

- Status: Accepted
- Date: 2026-12-11

## Context

The model service gives risk scores with one model version at a time, so an operator has to know
which version is in use. Running the service, these things can also happen:

- A new model can perform worse than the one before it. The service then has to go back to the
  previous model.
- A model file can be missing, broken or of another contract version.

The way the model service loads a model has to meet these conditions:

1. The model version that gave a risk score can be found in the settings and in every prediction
   record.
2. Going back to the previous model needs no new image and no code change.
3. A missing or broken model file, or one that does not match the contract, never produces a risk
   score.
4. The model file is not put in the container image, because each model is trained from OULAD data
   apart from the code and changes at other times than the code.

## Decision

The model service loads **the model version named by the `RISK_MODEL_VERSION` setting**, once, when
it starts, and checks the file before it starts to accept HTTP requests.

The following table compares this choice with the other ways that were considered against
conditions 1 to 4.

| Condition | Configured version, checked at start (chosen) | Newest version in the folder, chosen automatically | Model file replaced while running, without a restart | Model file in the image |
| --- | --- | --- | --- | --- |
| 1. The model version in use can be found | Yes | No: it depends on which files are in the folder | Yes | Yes |
| 2. Rollback without a new image | Yes | No: the newer file has to be removed | Yes | No: one image per model |
| 3. No risk score from a faulty file | Yes | Yes | Yes, but a replacement can fail while requests are served | Yes |
| 4. Model file outside the image | Yes | Yes | Yes | No |

### Start

When the model service starts, it works in this order:

1. It reads `models/risk/<RISK_MODEL_VERSION>/model.json` from the folder in `OBJECT_STORAGE_DIR`.
2. It checks the file against the contract `contracts/risk-model/v1.schema.json`
   ([ADR 0020](0020-risk-model-contract.md)).
3. It checks that the file's `modelVersion` equals `RISK_MODEL_VERSION`.
4. Only after all the steps above pass does it start to accept HTTP requests.

If any of these steps fails, the model service writes one error line to its log and exits with
a non-zero exit code, so a model that fails a check gives no risk score. The model service accepts
no HTTP requests until the model is fully loaded, so the readiness check (`GET /health/ready`) also
fails until then.

### Rollback

To go back to the previous model, the operator sets `RISK_MODEL_VERSION` to the previous version and
restarts the model service. Every prediction row records its `model_version`
([ADR 0023](0023-risk-predictions-and-reasons.md)), so the existing rows of the other version stay
as they are after the rollback. Running the same cutoff date again makes that run the latest
prediction run, and the at-risk learner API builds its list from the previous version's
predictions ([ADR 0026](0026-at-risk-learner-api.md)).

### docker compose

In the docker compose stack, the model service starts only when the compose profile `model` is
named. A model file exists only after the training step has run
([ADR 0019](0019-risk-model-training.md)), so the rest of the stack can start before training. The
folder of the model files is mounted read-only into the model service's container.

## Consequences

- Changing or rolling back the model takes a change of one setting and a restart.
- During the restart the model service does not answer, but the API and the tutor's list are not
  affected, because they read the predictions already recorded.
- A faulty model file is noticed before wrong risk scores pile up: the model service does not start,
  and its log holds the reason.
- The model files are in neither the image nor the repository, so each server that runs the model
  service needs the model files in its own object storage folder.
