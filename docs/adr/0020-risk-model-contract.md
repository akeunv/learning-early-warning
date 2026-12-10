# ADR 0020: Risk model contract - a JSON file of coefficients, checked with a JSON Schema

English | [한국어](0020-risk-model-contract.ko.md)

- Status: Accepted
- Date: 2026-12-10

## Context

The risk model contract is the agreement between two programs:

- **Training step**: Learns the risk model from OULAD: a coefficient for each feature, which weights
  that feature, and the intercept, the baseline when every feature is at its mean. It writes the
  result to a model file.
- **Model service**: Loads the model file of the version that its settings name, computes the
  features of each learner and gives the risk score.

The two are separate programs connected only by the model file, and they are released at different
times. If they computed a score in different ways from the same model file, the tutor's list would
show scores that the evaluation never measured. The model file format and the contract therefore
have to meet these conditions:

1. The model file can be read and reviewed without Python or scikit-learn, for example to see which
   feature raises the risk.
2. Loading a model file runs no code from the file.
3. The model service computes scores without depending on the scikit-learn version that trained the
   model.
4. The training step and the model service are tested against the same example scores, so a
   difference between their computations fails a test.

## Decision

The model file is a **JSON file** that holds the coefficients of the logistic regression and the
transform, the mean and the standard deviation of each feature, and the contract is the JSON Schema
file `contracts/risk-model/v1.schema.json`.

The following table compares this choice with the other formats that were considered against
conditions 1 to 4.

| Condition | JSON coefficients (chosen) | joblib (pickle) | ONNX |
| --- | --- | --- | --- |
| 1. Readable without Python | Yes | No: a binary Python format | No: a binary format |
| 2. Loading runs no code | Yes | No: loading a pickle can run code | Yes |
| 3. Scores without the scikit-learn version | Yes | No: the versions should match | Yes, with an ONNX runtime |
| 4. Same example scores on both sides | Yes | Yes | Yes |

### Model file fields

Version 1 of the contract defines the model file as a JSON object with these fields. A file with any
other field is rejected.

| Field | Value |
| --- | --- |
| `schemaVersion` | Always `1` in this file |
| `modelVersion` | The model version, a name that matches `^[a-z0-9]([a-z0-9.-]{0,61}[a-z0-9])?$` |
| `trainedAt` | When the model was trained, as an RFC 3339 date and time |
| `trainingData` | The SHA-256 hash of the raw OULAD zip and the course runs that trained the model |
| `features` | The five features of [ADR 0019](0019-risk-model-training.md), in that order, each with `name`, `transform` (`none` or `log1p`), `mean`, `scale` (the standard deviation, above 0) and `coefficient` |
| `intercept` | The intercept of the logistic regression (added in step 4 of Score computation below) |
| `trainer` | The library and its version that trained the model, such as `scikit-learn` `1.10.0` |

### Score computation

The risk score of a learner is computed in four steps:

1. For each feature, the value `x` is transformed: `log1p(x)` or `x`.
2. The transformed value is standardized as `(transformed x - mean) / scale`.
3. The standardized value is multiplied by the coefficient.
4. The sum of these products plus the intercept gives `z`. The intercept is a constant that does not
   depend on the features: it equals `z` when every transformed feature value equals its `mean`.

The score is the logistic function `1 / (1 + exp(-z))`, a number between 0 and 1.

### Tests

The folder `contracts/risk-model/examples` holds valid and invalid example model files.
`contracts/risk-model/examples/scoring.json` holds an example model, example feature values and the
expected score of each, computed to at least 12 decimal places.

The training step's tests check that:

- every model file that the training step writes passes the JSON Schema; every valid example passes
  and every invalid example fails;
- the scores computed from a written model file match scikit-learn's own predictions of the trained
  model within 1e-9;
- the scores computed for `scoring.json` match the expected scores within 1e-9.

The model service's tests use the same JSON Schema and `scoring.json`.

### Versioning

- A model version is never overwritten. The training step writes
  `models/risk/<model version>/model.json` and stops with an error when that version already exists.
- The model service loads the model file of the version that its settings name. Setting that version
  back to the previous one therefore rolls back to the previous model.

## Consequences

- Because the features are standardized, a reader who opens a model file can compare, from the
  coefficients alone, whether each feature raises or lowers the risk and by how much.
- The model service computes the score in a few lines of code without scikit-learn, so upgrading the
  scikit-learn version in the training step requires no change to the model service.
- The format fits a linear model. A model of another kind, such as a tree ensemble, needs a new
  contract version and a new format.
- The contract fixes the five features and their order, so a new feature or a new feature order is a
  new contract version. The model service also has its own computation for each feature, so a new
  feature requires a change to the model service as well.
