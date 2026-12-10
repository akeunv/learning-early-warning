import hashlib
import io
import json
import zipfile
from typing import Any

import pandas as pd
import pytest
import sklearn
from conftest import CONTRACT_DIR, FIXED_NOW
from jsonschema import Draft202012Validator

from learning_early_warning_ml.features import (
    COUNT_FEATURE_NAMES,
    FEATURE_NAMES,
    SNAPSHOT_DAYS,
    build_training_examples,
)
from learning_early_warning_ml.risk_model import risk_scores, to_document
from learning_early_warning_ml.training import (
    EVALUATION_PRESENTATIONS,
    TRAINING_PRESENTATIONS,
    NoExamplesError,
    TrainingResult,
    train_risk_model,
)


def _table(archive: zipfile.ZipFile, name: str) -> pd.DataFrame:
    return pd.read_csv(io.BytesIO(archive.read(f"{name}.csv")), na_values=["?"])


@pytest.fixture(scope="module")
def examples(oulad_zip: bytes) -> pd.DataFrame:
    with zipfile.ZipFile(io.BytesIO(oulad_zip)) as archive:
        return build_training_examples(
            _table(archive, "studentInfo"),
            _table(archive, "studentRegistration").astype(
                {"date_registration": "Int32", "date_unregistration": "Int32"}
            ),
            _table(archive, "studentVle"),
        )


@pytest.fixture(scope="module")
def raw_sha256(oulad_zip: bytes) -> str:
    return hashlib.sha256(oulad_zip).hexdigest()


@pytest.fixture(scope="module")
def result(examples: pd.DataFrame, raw_sha256: str) -> TrainingResult:
    return train_risk_model(
        examples, model_version="test-1", trained_at=FIXED_NOW, raw_sha256=raw_sha256
    )


def test_model_file_passes_the_contract_schema(result: TrainingResult) -> None:
    schema = json.loads((CONTRACT_DIR / "v1.schema.json").read_text(encoding="utf-8"))

    errors = list(Draft202012Validator(schema).iter_errors(to_document(result.model)))

    assert errors == []


def test_model_file_records_version_data_and_trainer(
    result: TrainingResult, raw_sha256: str
) -> None:
    model = result.model

    assert model.model_version == "test-1"
    assert model.trained_at == FIXED_NOW
    assert model.raw_sha256 == raw_sha256
    assert [(run.code_module, run.code_presentation) for run in model.course_runs] == [
        ("AAA", "2013B"),
        ("AAA", "2013J"),
        ("AAA", "2014B"),
    ]
    assert (model.trainer_name, model.trainer_version) == ("scikit-learn", sklearn.__version__)


def test_features_have_the_contract_order_and_transforms(result: TrainingResult) -> None:
    features = result.model.features

    assert [feature.name for feature in features] == list(FEATURE_NAMES)
    assert [feature.transform for feature in features] == [
        "log1p" if feature.name in COUNT_FEATURE_NAMES else "none" for feature in features
    ]
    assert all(feature.scale > 0 for feature in features)


def test_model_file_scores_match_scikit_learn_predictions(
    result: TrainingResult, examples: pd.DataFrame
) -> None:
    feature_values = examples[list(FEATURE_NAMES)]

    from_file = risk_scores(result.model, feature_values)
    from_estimator = result.estimator.predict_proba(feature_values)[:, 1]

    assert from_file.tolist() == pytest.approx(from_estimator.tolist(), abs=1e-9, rel=0)


def test_training_uses_only_the_training_course_runs(
    result: TrainingResult, examples: pd.DataFrame
) -> None:
    training = examples[examples["code_presentation"].isin(TRAINING_PRESENTATIONS)]
    days = training["days_since_start"]

    assert result.model.features[0].mean == pytest.approx(days.mean(), abs=1e-12)
    assert result.model.features[0].scale == pytest.approx(days.std(ddof=0), abs=1e-12)


def test_metrics_report_the_evaluation_overall_and_by_snapshot_day(
    result: TrainingResult, examples: pd.DataFrame
) -> None:
    metrics = result.metrics
    evaluation = examples[examples["code_presentation"].isin(EVALUATION_PRESENTATIONS)]

    assert metrics["modelVersion"] == "test-1"
    assert metrics["training"]["presentations"] == list(TRAINING_PRESENTATIONS)
    assert metrics["evaluation"]["presentations"] == list(EVALUATION_PRESENTATIONS)
    overall = metrics["evaluation"]["overall"]
    assert overall["exampleCount"] == len(evaluation)
    assert overall["atRiskShare"] == pytest.approx(evaluation["outcome"].mean())
    by_day = metrics["evaluation"]["bySnapshotDay"]
    assert [entry["snapshotDay"] for entry in by_day] == list(SNAPSHOT_DAYS)
    for entry in [overall, *by_day]:
        assert 0 <= entry["rocAuc"] <= 1
        assert 0 <= entry["prAuc"] <= 1
    assert overall["rocAuc"] > 0.7


def test_metrics_are_json(result: TrainingResult) -> None:
    def no_constant(value: str) -> Any:
        raise ValueError(value)

    text = json.dumps(result.metrics, allow_nan=False)

    assert json.loads(text, parse_constant=no_constant) == result.metrics


def test_training_twice_gives_the_same_model(
    result: TrainingResult, examples: pd.DataFrame, raw_sha256: str
) -> None:
    again = train_risk_model(
        examples, model_version="test-1", trained_at=FIXED_NOW, raw_sha256=raw_sha256
    )

    assert again.model == result.model


def test_without_evaluation_examples_training_stops(
    examples: pd.DataFrame, raw_sha256: str
) -> None:
    training_only = examples[examples["code_presentation"].isin(TRAINING_PRESENTATIONS)]

    with pytest.raises(NoExamplesError, match="evaluation"):
        train_risk_model(
            training_only, model_version="test-1", trained_at=FIXED_NOW, raw_sha256=raw_sha256
        )
