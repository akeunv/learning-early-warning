"""Shared test data: a synthetic OULAD zip in the published file format, and contract paths."""

import io
import zipfile
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pytest

from learning_early_warning_ml.storage import LocalFolderStorage

CONTRACT_DIR = Path(__file__).resolve().parents[2] / "contracts" / "risk-model"
FIXED_NOW = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)

COURSE_RUNS = (
    ("AAA", "2013B"),
    ("AAA", "2013J"),
    ("AAA", "2014B"),
    ("AAA", "2014J"),
    ("BBB", "2014J"),
)
FINAL_RESULTS = ("Distinction", "Pass", "Fail", "Withdrawn")


def _csv(header: list[str], rows: list[list[object]]) -> bytes:
    """CSV as OULAD publishes it: every value quoted, CRLF line ends, '?' for a missing value."""
    table: list[list[object]] = [[*header], *rows]
    lines = [",".join(f'"{value}"' for value in row) for row in table]
    return ("\r\n".join(lines) + "\r\n").encode("utf-8")


def make_oulad_zip(learners_per_run: int = 30, seed: int = 7) -> bytes:
    """A small OULAD zip whose learners who withdraw or fail click less, so training can learn."""
    random = np.random.default_rng(seed)
    student_info: list[list[object]] = []
    registrations: list[list[object]] = []
    clicks: list[list[object]] = []
    student_id = 1000
    for code_module, code_presentation in COURSE_RUNS:
        for index in range(learners_per_run):
            student_id += 1
            final_result = FINAL_RESULTS[index % 4]
            at_risk = final_result in ("Fail", "Withdrawn")
            student_info.append(
                [
                    code_module,
                    code_presentation,
                    student_id,
                    "F",
                    "Scotland",
                    "HE Qualification",
                    "?" if index == 0 else "20-30%",
                    "35-55",
                    0,
                    60,
                    "N",
                    final_result,
                ]
            )
            unregistration: object = (
                int(random.integers(20, 60)) if final_result == "Withdrawn" else "?"
            )
            registrations.append(
                [
                    code_module,
                    code_presentation,
                    student_id,
                    int(random.integers(-60, 0)),
                    unregistration,
                ]
            )
            last_day = unregistration if isinstance(unregistration, int) else 80
            daily_rate = 0.15 if at_risk else 0.6
            for day in range(-5, last_day):
                if random.random() < daily_rate:
                    clicks.append(
                        [
                            code_module,
                            code_presentation,
                            student_id,
                            500 + day % 3,
                            day,
                            int(random.integers(1, 12)),
                        ]
                    )

    tables = {
        "assessments.csv": _csv(
            [
                "code_module",
                "code_presentation",
                "id_assessment",
                "assessment_type",
                "date",
                "weight",
            ],
            [["AAA", "2013J", 1752, "TMA", 19, 10], ["AAA", "2013J", 1757, "Exam", "?", 100]],
        ),
        "courses.csv": _csv(
            ["code_module", "code_presentation", "module_presentation_length"],
            [[module, presentation, 268] for module, presentation in COURSE_RUNS],
        ),
        "studentAssessment.csv": _csv(
            ["id_assessment", "id_student", "date_submitted", "is_banked", "score"],
            [[1752, 1001, 18, 0, 78], [1752, 1002, 22, 0, "?"]],
        ),
        "studentInfo.csv": _csv(
            [
                "code_module",
                "code_presentation",
                "id_student",
                "gender",
                "region",
                "highest_education",
                "imd_band",
                "age_band",
                "num_of_prev_attempts",
                "studied_credits",
                "disability",
                "final_result",
            ],
            student_info,
        ),
        "studentRegistration.csv": _csv(
            [
                "code_module",
                "code_presentation",
                "id_student",
                "date_registration",
                "date_unregistration",
            ],
            registrations,
        ),
        "studentVle.csv": _csv(
            ["code_module", "code_presentation", "id_student", "id_site", "date", "sum_click"],
            clicks,
        ),
        "vle.csv": _csv(
            [
                "id_site",
                "code_module",
                "code_presentation",
                "activity_type",
                "week_from",
                "week_to",
            ],
            [[500, "AAA", "2013J", "resource", "?", "?"], [501, "AAA", "2013J", "quiz", 1, 2]],
        ),
        "OULAD.names": b"Synthetic test data in the OULAD file format.\r\n",
    }
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in tables.items():
            archive.writestr(name, content)
    return buffer.getvalue()


@pytest.fixture(scope="session")
def oulad_zip() -> bytes:
    return make_oulad_zip()


@pytest.fixture
def storage(tmp_path: Path) -> LocalFolderStorage:
    return LocalFolderStorage(tmp_path / "storage")


class FakeDownload:
    """Returns the given bytes and records each requested URL."""

    def __init__(self, content: bytes) -> None:
        self.content = content
        self.urls: list[str] = []

    def __call__(self, url: str) -> bytes:
        self.urls.append(url)
        return self.content


def fixed_clock() -> datetime:
    return FIXED_NOW


def failing_download(url: str) -> bytes:
    raise AssertionError(f"unexpected download of {url}")
