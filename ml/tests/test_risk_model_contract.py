"""The risk model contract (ADR 0020): JSON Schema examples, shared example scores, file round trip.

The model service runs the same checks against the same files.
"""

import json
import math
from dataclasses import replace
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
from conftest import CONTRACT_DIR
from jsonschema import Draft202012Validator

from learning_early_warning_ml.risk_model import (
    from_document,
    is_valid_model_version,
    risk_score,
    risk_scores,
    to_document,
    to_json_bytes,
)

VALID_EXAMPLES = sorted((CONTRACT_DIR / "examples" / "valid").glob("*.json"))
INVALID_EXAMPLES = sorted((CONTRACT_DIR / "examples" / "invalid").glob("*.json"))
SCORING = json.loads((CONTRACT_DIR / "examples" / "scoring.json").read_text(encoding="utf-8"))


def _load(path: Path) -> dict[str, Any]:
    document: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return document


@pytest.fixture(scope="module")
def validator() -> Draft202012Validator:
    schema = _load(CONTRACT_DIR / "v1.schema.json")
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


def test_example_folders_are_not_empty() -> None:
    assert VALID_EXAMPLES
    assert INVALID_EXAMPLES


@pytest.mark.parametrize("path", VALID_EXAMPLES, ids=lambda path: path.stem)
def test_valid_example_passes_the_schema(validator: Draft202012Validator, path: Path) -> None:
    assert list(validator.iter_errors(_load(path))) == []


@pytest.mark.parametrize("path", INVALID_EXAMPLES, ids=lambda path: path.stem)
def test_invalid_example_fails_the_schema(validator: Draft202012Validator, path: Path) -> None:
    assert list(validator.iter_errors(_load(path))) != []


def test_scoring_model_passes_the_schema(validator: Draft202012Validator) -> None:
    assert list(validator.iter_errors(SCORING["model"])) == []


@pytest.mark.parametrize("case", SCORING["cases"], ids=lambda case: case["name"])
def test_risk_score_matches_the_expected_score(case: dict[str, Any]) -> None:
    model = from_document(SCORING["model"])

    score = risk_score(model, case["features"])

    assert score == pytest.approx(case["expectedRiskScore"], abs=SCORING["tolerance"], rel=0)


def test_risk_scores_match_the_single_scores() -> None:
    model = from_document(SCORING["model"])
    frame = pd.DataFrame([case["features"] for case in SCORING["cases"]])

    scores = risk_scores(model, frame)

    expected = [case["expectedRiskScore"] for case in SCORING["cases"]]
    assert scores.tolist() == pytest.approx(expected, abs=SCORING["tolerance"], rel=0)


@pytest.mark.parametrize("path", VALID_EXAMPLES, ids=lambda path: path.stem)
def test_document_round_trip_keeps_every_field(path: Path) -> None:
    document = _load(path)

    assert to_document(from_document(document)) == document


def test_json_bytes_pass_the_schema(validator: Draft202012Validator) -> None:
    model = from_document(SCORING["model"])

    document = json.loads(to_json_bytes(model).decode("utf-8"))

    assert list(validator.iter_errors(document)) == []
    assert document == SCORING["model"]


def test_trained_at_keeps_the_time_zone_offset() -> None:
    document = _load(
        CONTRACT_DIR / "examples" / "valid" / "zero-coefficients-time-zone-offset.json"
    )

    model = from_document(document)

    assert model.trained_at.utcoffset() is not None
    assert to_document(model)["trainedAt"] == document["trainedAt"]


@pytest.mark.parametrize("bad_value", [math.nan, math.inf])
def test_json_bytes_reject_values_that_json_cannot_hold(bad_value: float) -> None:
    model = from_document(SCORING["model"])

    with pytest.raises(ValueError, match="JSON"):
        to_json_bytes(replace(model, intercept=bad_value))


@pytest.mark.parametrize(
    ("name", "valid"),
    [
        ("2026-12-10.1", True),
        ("baseline", True),
        ("a" * 63, True),
        ("a" * 64, False),
        ("Model-1", False),
        ("-leading-hyphen", False),
        ("../escape", False),
        ("", False),
    ],
)
def test_model_version_names(name: str, valid: bool) -> None:
    assert is_valid_model_version(name) is valid
