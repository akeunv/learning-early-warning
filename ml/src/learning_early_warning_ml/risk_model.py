"""The risk model file of contracts/risk-model/v1.schema.json: reading, writing and scoring."""

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, cast

import numpy as np
import numpy.typing as npt
import pandas as pd

from learning_early_warning_ml.timestamps import to_rfc3339

SCHEMA_VERSION = 1
MODEL_VERSION_PATTERN = r"^[a-z0-9]([a-z0-9.-]{0,61}[a-z0-9])?$"

Transform = Literal["log1p", "none"]


@dataclass(frozen=True)
class Feature:
    name: str
    transform: Transform
    mean: float
    scale: float
    coefficient: float


@dataclass(frozen=True)
class CourseRun:
    code_module: str
    code_presentation: str


@dataclass(frozen=True)
class RiskModel:
    model_version: str
    trained_at: datetime
    raw_sha256: str
    course_runs: tuple[CourseRun, ...]
    features: tuple[Feature, ...]
    intercept: float
    trainer_name: str
    trainer_version: str


def is_valid_model_version(model_version: str) -> bool:
    """Whether the name matches MODEL_VERSION_PATTERN."""
    return re.fullmatch(MODEL_VERSION_PATTERN, model_version) is not None


def apply_transform(
    transform: Transform, values: npt.NDArray[np.float64]
) -> npt.NDArray[np.float64]:
    """The feature values after the feature's transform."""
    return np.log1p(values) if transform == "log1p" else values


def to_document(model: RiskModel) -> dict[str, Any]:
    """The model as the JSON object of the contract."""
    return {
        "schemaVersion": SCHEMA_VERSION,
        "modelVersion": model.model_version,
        "trainedAt": to_rfc3339(model.trained_at),
        "trainingData": {
            "rawSha256": model.raw_sha256,
            "courseRuns": [
                {"codeModule": run.code_module, "codePresentation": run.code_presentation}
                for run in model.course_runs
            ],
        },
        "features": [
            {
                "name": feature.name,
                "transform": feature.transform,
                "mean": feature.mean,
                "scale": feature.scale,
                "coefficient": feature.coefficient,
            }
            for feature in model.features
        ],
        "intercept": model.intercept,
        "trainer": {"name": model.trainer_name, "version": model.trainer_version},
    }


def from_document(document: Mapping[str, Any]) -> RiskModel:
    """The model from a JSON object that already passed the contract's JSON Schema."""
    training_data = document["trainingData"]
    return RiskModel(
        model_version=document["modelVersion"],
        trained_at=datetime.fromisoformat(document["trainedAt"]),
        raw_sha256=training_data["rawSha256"],
        course_runs=tuple(
            CourseRun(code_module=run["codeModule"], code_presentation=run["codePresentation"])
            for run in training_data["courseRuns"]
        ),
        features=tuple(
            Feature(
                name=feature["name"],
                transform=cast(Transform, feature["transform"]),
                mean=float(feature["mean"]),
                scale=float(feature["scale"]),
                coefficient=float(feature["coefficient"]),
            )
            for feature in document["features"]
        ),
        intercept=float(document["intercept"]),
        trainer_name=document["trainer"]["name"],
        trainer_version=document["trainer"]["version"],
    )


def to_json_bytes(model: RiskModel) -> bytes:
    """UTF-8 JSON of the model.

    Raises ValueError for a value that JSON cannot hold, such as NaN or infinity.
    """
    try:
        text = json.dumps(to_document(model), indent=2, allow_nan=False)
    except ValueError as error:
        raise ValueError(f"the model holds a value that JSON cannot hold: {error}") from error
    return (text + "\n").encode("utf-8")


def risk_score(model: RiskModel, feature_values: Mapping[str, float]) -> float:
    """Risk score of one learner from the feature values, keyed by feature name."""
    values = np.array([[feature_values[feature.name] for feature in model.features]], np.float64)
    return float(_scores(model, values)[0])


def risk_scores(model: RiskModel, feature_values: pd.DataFrame) -> npt.NDArray[np.float64]:
    """Risk scores of many learners; the frame has one column per feature name."""
    names = [feature.name for feature in model.features]
    return _scores(model, feature_values[names].to_numpy(dtype=np.float64))


def _scores(model: RiskModel, values: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
    """sigmoid(intercept + sum of coefficient * (transform(value) - mean) / scale) for each row.

    Raises ValueError for a missing or infinite feature value.
    """
    if not np.isfinite(values).all():
        raise ValueError("feature values must be finite numbers")
    linear = np.full(values.shape[0], model.intercept, dtype=np.float64)
    for column, feature in enumerate(model.features):
        standardized = (apply_transform(feature.transform, values[:, column]) - feature.mean) / (
            feature.scale
        )
        linear += feature.coefficient * standardized
    # sigmoid(z) = exp(-log(1 + exp(-z))), which neither overflows nor loses small scores.
    scores: npt.NDArray[np.float64] = np.exp(-np.logaddexp(0.0, -linear))
    return scores
