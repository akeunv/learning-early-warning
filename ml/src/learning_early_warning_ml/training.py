"""Risk model training and evaluation (ADR 0019)."""

from dataclasses import dataclass
from datetime import datetime
from typing import Any

import numpy as np
import numpy.typing as npt
import pandas as pd
import sklearn
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import FunctionTransformer, StandardScaler

from learning_early_warning_ml.features import COUNT_FEATURE_NAMES, FEATURE_NAMES
from learning_early_warning_ml.risk_model import (
    CourseRun,
    Feature,
    RiskModel,
    Transform,
    apply_transform,
    risk_scores,
)
from learning_early_warning_ml.timestamps import to_rfc3339

TRAINING_PRESENTATIONS = ("2013B", "2013J", "2014B")
EVALUATION_PRESENTATIONS = ("2014J",)
METRIC_DECIMALS = 6
FEATURE_TRANSFORMS: dict[str, Transform] = {
    name: "log1p" if name in COUNT_FEATURE_NAMES else "none" for name in FEATURE_NAMES
}


class NoExamplesError(ValueError):
    """The training or the evaluation course runs have no examples, or only one outcome."""


@dataclass(frozen=True)
class TrainingResult:
    model: RiskModel
    metrics: dict[str, Any]
    estimator: Pipeline


def train_risk_model(
    examples: pd.DataFrame,
    *,
    model_version: str,
    trained_at: datetime,
    raw_sha256: str,
) -> TrainingResult:
    """Fits a logistic regression on the training course runs, evaluates it on the evaluation
    course runs, and returns the model file contents and the metrics."""
    training = _examples_of("training", examples, TRAINING_PRESENTATIONS)
    evaluation = _examples_of("evaluation", examples, EVALUATION_PRESENTATIONS)

    estimator = Pipeline(
        [
            ("transform", FunctionTransformer(_transform_features)),
            ("standardize", StandardScaler()),
            ("classify", LogisticRegression()),
        ]
    )
    estimator.fit(training[list(FEATURE_NAMES)], training["outcome"].to_numpy())

    scaler: StandardScaler = estimator.named_steps["standardize"]
    classifier: LogisticRegression = estimator.named_steps["classify"]
    course_runs = sorted(
        set(zip(training["code_module"], training["code_presentation"], strict=True))
    )
    model = RiskModel(
        model_version=model_version,
        trained_at=trained_at,
        raw_sha256=raw_sha256,
        course_runs=tuple(CourseRun(module, presentation) for module, presentation in course_runs),
        features=tuple(
            Feature(
                name=name,
                transform=FEATURE_TRANSFORMS[name],
                mean=float(scaler.mean_[index]),
                scale=float(scaler.scale_[index]),
                coefficient=float(classifier.coef_[0][index]),
            )
            for index, name in enumerate(FEATURE_NAMES)
        ),
        intercept=float(classifier.intercept_[0]),
        trainer_name="scikit-learn",
        trainer_version=sklearn.__version__,
    )

    scores = risk_scores(model, evaluation[list(FEATURE_NAMES)])
    outcomes = evaluation["outcome"].to_numpy()
    days = evaluation["snapshot_day"].to_numpy()
    metrics = {
        "modelVersion": model_version,
        "trainedAt": to_rfc3339(trained_at),
        "training": {
            "presentations": list(TRAINING_PRESENTATIONS),
            "exampleCount": len(training),
            "atRiskShare": float(training["outcome"].mean()),
        },
        "evaluation": {
            "presentations": list(EVALUATION_PRESENTATIONS),
            "overall": _evaluate(outcomes, scores),
            "bySnapshotDay": [
                {"snapshotDay": int(day), **_evaluate(outcomes[days == day], scores[days == day])}
                for day in sorted(set(days.tolist()))
            ],
        },
    }
    return TrainingResult(model=model, metrics=metrics, estimator=estimator)


def _examples_of(
    purpose: str, examples: pd.DataFrame, presentations: tuple[str, ...]
) -> pd.DataFrame:
    chosen = examples[examples["code_presentation"].isin(presentations)]
    if chosen["outcome"].nunique() < 2:
        raise NoExamplesError(
            f"the {purpose} course runs {', '.join(presentations)} need examples of both outcomes,"
            f" found {len(chosen)} examples"
        )
    return chosen


def _transform_features(values: pd.DataFrame) -> npt.NDArray[np.float64]:
    """The features in FEATURE_NAMES order after each feature's transform."""
    return np.column_stack(
        [
            apply_transform(FEATURE_TRANSFORMS[name], values[name].to_numpy(dtype=np.float64))
            for name in FEATURE_NAMES
        ]
    )


def _evaluate(outcomes: npt.NDArray[Any], scores: npt.NDArray[np.float64]) -> dict[str, Any]:
    """Example count, share at risk, ROC AUC and PR AUC; the AUCs are null for one outcome only.

    The AUCs are rounded to METRIC_DECIMALS places, which also removes floating-point sums
    slightly above 1.
    """
    both_outcomes = len(set(outcomes.tolist())) == 2
    return {
        "exampleCount": len(outcomes),
        "atRiskShare": float(outcomes.mean()),
        "rocAuc": round(float(roc_auc_score(outcomes, scores)), METRIC_DECIMALS)
        if both_outcomes
        else None,
        "prAuc": round(float(average_precision_score(outcomes, scores)), METRIC_DECIMALS)
        if both_outcomes
        else None,
    }
