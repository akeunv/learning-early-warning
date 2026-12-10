import pandas as pd
import pytest

from learning_early_warning_ml.features import (
    FEATURE_NAMES,
    SNAPSHOT_DAYS,
    UnknownFinalResultError,
    build_training_examples,
)

RUN = {"code_module": "AAA", "code_presentation": "2013J"}


def _info(*rows: tuple[int, str]) -> pd.DataFrame:
    return pd.DataFrame(
        [{**RUN, "id_student": student, "final_result": result} for student, result in rows]
    )


def _registration(*rows: tuple[int, int | None, int | None]) -> pd.DataFrame:
    return pd.DataFrame(
        [
            {
                **RUN,
                "id_student": student,
                "date_registration": registered,
                "date_unregistration": unregistered,
            }
            for student, registered, unregistered in rows
        ]
    ).astype({"date_registration": "Int32", "date_unregistration": "Int32"})


def _clicks(*rows: tuple[int, int, int]) -> pd.DataFrame:
    return pd.DataFrame(
        [
            {**RUN, "id_student": student, "id_site": 1, "date": day, "sum_click": count}
            for student, day, count in rows
        ],
        columns=[*RUN, "id_student", "id_site", "date", "sum_click"],
    ).astype({"id_student": "int64", "date": "int32", "sum_click": "int32"})


def _example(examples: pd.DataFrame, student: int, day: int) -> pd.Series:
    rows = examples[(examples["id_student"] == student) & (examples["snapshot_day"] == day)]
    assert len(rows) == 1
    return rows.iloc[0]


def test_snapshot_days_are_every_week_to_day_70() -> None:
    assert SNAPSHOT_DAYS == (7, 14, 21, 28, 35, 42, 49, 56, 63, 70)


def test_features_count_only_days_before_the_snapshot_day() -> None:
    examples = build_training_examples(
        _info((1, "Pass")),
        _registration((1, -10, None)),
        _clicks((1, -3, 4), (1, 0, 1), (1, 2, 5), (1, 2, 1), (1, 9, 3), (1, 13, 2), (1, 14, 100)),
        snapshot_days=[7, 14],
    )

    day_7 = _example(examples, 1, 7)
    assert day_7[list(FEATURE_NAMES)].tolist() == [7, 11, 2, 11, 5]

    day_14 = _example(examples, 1, 14)
    assert day_14[list(FEATURE_NAMES)].tolist() == [14, 16, 4, 5, 1]


def test_clicks_before_the_start_count_as_day_zero() -> None:
    examples = build_training_examples(
        _info((1, "Pass")),
        _registration((1, -30, None)),
        _clicks((1, -20, 2), (1, -1, 3)),
        snapshot_days=[7],
    )

    day_7 = _example(examples, 1, 7)
    assert day_7["click_count_total"] == 5
    assert day_7["active_day_count"] == 1
    assert day_7["click_count_last_7_days"] == 5
    assert day_7["days_since_last_activity"] == 7


def test_a_learner_without_clicks_has_zero_counts_and_the_snapshot_day_as_inactivity() -> None:
    examples = build_training_examples(
        _info((1, "Fail")), _registration((1, -5, None)), _clicks(), snapshot_days=[21]
    )

    day_21 = _example(examples, 1, 21)
    assert day_21[list(FEATURE_NAMES)].tolist() == [21, 0, 0, 0, 21]


def test_learners_are_chosen_by_registration_at_each_snapshot_day() -> None:
    examples = build_training_examples(
        _info((1, "Withdrawn"), (2, "Pass"), (3, "Pass"), (4, "Withdrawn")),
        _registration((1, -10, 10), (2, 10, None), (3, None, None), (4, -10, 14)),
        _clicks(),
        snapshot_days=[7, 14],
    )

    chosen = set(zip(examples["id_student"], examples["snapshot_day"], strict=True))
    assert chosen == {(1, 7), (2, 14), (4, 7), (4, 14)}


@pytest.mark.parametrize(
    ("final_result", "outcome"), [("Withdrawn", 1), ("Fail", 1), ("Pass", 0), ("Distinction", 0)]
)
def test_outcome_is_one_for_withdrawal_or_failure(final_result: str, outcome: int) -> None:
    examples = build_training_examples(
        _info((1, final_result)), _registration((1, -10, None)), _clicks(), snapshot_days=[7]
    )

    assert _example(examples, 1, 7)["outcome"] == outcome


def test_an_unknown_final_result_is_an_error() -> None:
    with pytest.raises(UnknownFinalResultError, match="Unknown"):
        build_training_examples(
            _info((1, "Unknown")), _registration((1, -10, None)), _clicks(), snapshot_days=[7]
        )


def test_learners_are_kept_apart_by_course_run() -> None:
    info = pd.concat([_info((1, "Pass")), _info((1, "Fail")).assign(code_presentation="2014J")])
    registration = pd.concat(
        [
            _registration((1, -10, None)),
            _registration((1, -10, None)).assign(code_presentation="2014J"),
        ]
    )
    clicks = _clicks((1, 1, 4))

    examples = build_training_examples(info, registration, clicks, snapshot_days=[7])

    by_run = examples.set_index("code_presentation")
    assert by_run.loc["2013J", "click_count_total"] == 4
    assert by_run.loc["2014J", "click_count_total"] == 0
    assert by_run.loc["2014J", "outcome"] == 1
