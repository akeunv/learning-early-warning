"""Training examples at weekly snapshot days (ADR 0019)."""

from collections.abc import Sequence

import pandas as pd

SNAPSHOT_DAYS = (7, 14, 21, 28, 35, 42, 49, 56, 63, 70)
FEATURE_NAMES = (
    "days_since_start",
    "click_count_total",
    "active_day_count",
    "click_count_last_7_days",
    "days_since_last_activity",
)
COUNT_FEATURE_NAMES = ("click_count_total", "active_day_count", "click_count_last_7_days")
KEY_COLUMNS = ("code_module", "code_presentation", "id_student")
AT_RISK_RESULTS = ("Withdrawn", "Fail")
NOT_AT_RISK_RESULTS = ("Pass", "Distinction")


class UnknownFinalResultError(ValueError):
    """A final_result that is not one of the four OULAD results."""


def build_training_examples(
    student_info: pd.DataFrame,
    student_registration: pd.DataFrame,
    student_vle: pd.DataFrame,
    snapshot_days: Sequence[int] = SNAPSHOT_DAYS,
) -> pd.DataFrame:
    """One row per learner, course run and snapshot day: KEY_COLUMNS, snapshot_day,
    FEATURE_NAMES and outcome (1 for Withdrawn or Fail, 0 for Pass or Distinction)."""
    keys = list(KEY_COLUMNS)
    known = {*AT_RISK_RESULTS, *NOT_AT_RISK_RESULTS}
    unknown = sorted({str(result) for result in student_info["final_result"]} - known)
    if unknown:
        raise UnknownFinalResultError(f"unknown final_result values: {', '.join(unknown)}")

    learners = student_info[[*keys, "final_result"]].merge(
        student_registration[[*keys, "date_registration", "date_unregistration"]],
        on=keys,
        how="inner",
        validate="one_to_one",
    )
    learners["outcome"] = learners["final_result"].isin(AT_RISK_RESULTS).astype("int64")
    daily_clicks = _daily_clicks(student_vle)

    examples = [
        _examples_at(learners, daily_clicks, snapshot_day) for snapshot_day in snapshot_days
    ]
    columns = [*keys, "snapshot_day", *FEATURE_NAMES, "outcome"]
    if not examples:
        return pd.DataFrame(columns=columns)
    combined = pd.concat(examples, ignore_index=True)[columns]
    return combined.sort_values([*keys, "snapshot_day"], ignore_index=True)


def _daily_clicks(student_vle: pd.DataFrame) -> pd.DataFrame:
    """Clicks per learner, course run and day, with days before the start counted as day 0."""
    clicks = student_vle[[*KEY_COLUMNS, "date", "sum_click"]].assign(
        day=lambda frame: frame["date"].clip(lower=0).astype("int64"),
        sum_click=lambda frame: frame["sum_click"].astype("int64"),
    )
    daily = clicks.groupby([*KEY_COLUMNS, "day"], as_index=False).agg(
        sum_click=("sum_click", "sum")
    )
    return daily.loc[daily["sum_click"] > 0]


def _examples_at(
    learners: pd.DataFrame, daily_clicks: pd.DataFrame, snapshot_day: int
) -> pd.DataFrame:
    keys = list(KEY_COLUMNS)
    registered = (learners["date_registration"] <= snapshot_day).fillna(False).astype(bool)
    unregistered = (learners["date_unregistration"] < snapshot_day).fillna(False).astype(bool)
    chosen = learners.loc[registered & ~unregistered, [*keys, "outcome"]]

    before = daily_clicks[daily_clicks["day"] < snapshot_day]
    so_far = before.groupby(keys, as_index=False).agg(
        click_count_total=("sum_click", "sum"),
        active_day_count=("day", "size"),
        last_active_day=("day", "max"),
    )
    last_week = (
        before[before["day"] >= snapshot_day - 7]
        .groupby(keys, as_index=False)
        .agg(click_count_last_7_days=("sum_click", "sum"))
    )

    examples = chosen.merge(so_far, on=keys, how="left").merge(last_week, on=keys, how="left")
    counts = ["click_count_total", "active_day_count", "click_count_last_7_days"]
    examples[counts] = examples[counts].fillna(0).astype("int64")
    examples["days_since_last_activity"] = (
        (snapshot_day - examples["last_active_day"]).fillna(snapshot_day).astype("int64")
    )
    examples["days_since_start"] = snapshot_day
    examples["snapshot_day"] = snapshot_day
    return examples.drop(columns="last_active_day")
