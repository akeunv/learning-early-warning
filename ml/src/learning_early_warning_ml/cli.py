"""Command-line entry point `early-warning-ml`.

Usage:
    early-warning-ml ingest --source oulad
    early-warning-ml train --model-version <name>

Settings: OBJECT_STORAGE_DIR, the object storage folder (default: the data folder at the
repository root). Precedence: default < .env at the repository root < environment variable.

Example (from the repository root):
    uv run --directory ml early-warning-ml ingest --source oulad
    uv run --directory ml early-warning-ml train --model-version 2026-12-10.1
"""

import argparse
import http.client
import json
import logging
import os
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from dotenv import dotenv_values

from learning_early_warning_ml import __version__
from learning_early_warning_ml.features import UnknownFinalResultError, build_training_examples
from learning_early_warning_ml.oulad import (
    OULAD_URL,
    Clock,
    Download,
    ManifestMissingError,
    OuladFormatError,
    current_raw_sha256,
    download_over_https,
    ingest_oulad,
    read_curated_table,
)
from learning_early_warning_ml.risk_model import (
    MODEL_VERSION_PATTERN,
    is_valid_model_version,
    to_json_bytes,
)
from learning_early_warning_ml.storage import (
    InvalidStoragePathError,
    LocalFolderStorage,
    ObjectStorage,
)
from learning_early_warning_ml.training import NoExamplesError, train_risk_model

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
OBJECT_STORAGE_DIR = "OBJECT_STORAGE_DIR"

logger = logging.getLogger("early_warning_ml")


class CommandError(Exception):
    """A failure that the command reports in one line instead of a stack trace."""


@dataclass(frozen=True)
class Settings:
    object_storage_dir: Path


def load_settings(environ: Mapping[str, str], dotenv_path: Path) -> Settings:
    from_dotenv = dotenv_values(dotenv_path) if dotenv_path.is_file() else {}
    value = environ.get(OBJECT_STORAGE_DIR) or from_dotenv.get(OBJECT_STORAGE_DIR) or "data"
    # A relative folder is relative to the repository root, whatever the working directory is.
    folder = Path(value)
    return Settings(object_storage_dir=folder if folder.anchor else REPOSITORY_ROOT / folder)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="early-warning-ml",
        description="Ingests OULAD and trains the learner risk model.",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    commands = parser.add_subparsers(dest="command", required=True)

    ingest = commands.add_parser("ingest", help="Download a dataset and convert it to Parquet.")
    ingest.add_argument("--source", required=True, choices=["oulad"])

    train = commands.add_parser("train", help="Train the risk model and write a model version.")
    train.add_argument("--model-version", required=True, type=_model_version)
    return parser


def _model_version(value: str) -> str:
    if not is_valid_model_version(value):
        raise argparse.ArgumentTypeError(f"must match {MODEL_VERSION_PATTERN}")
    return value


def main(
    argv: Sequence[str] | None = None,
    *,
    download: Download | None = None,
    now: Clock | None = None,
) -> int:
    arguments = build_parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    settings = load_settings(os.environ, REPOSITORY_ROOT / ".env")
    storage = LocalFolderStorage(settings.object_storage_dir)
    clock = now or (lambda: datetime.now(UTC))
    try:
        if arguments.command == "ingest":
            _ingest(storage, download or download_over_https, clock)
        else:
            _train(storage, arguments.model_version, clock)
    except (CommandError, InvalidStoragePathError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


def _ingest(storage: ObjectStorage, download: Download, now: Clock) -> None:
    try:
        result = ingest_oulad(storage, download, now)
    except OuladFormatError as error:
        raise CommandError(str(error)) from error
    except (OSError, http.client.HTTPException) as error:
        raise CommandError(f"the download from {OULAD_URL} failed: {error!r}") from error
    if result.downloaded:
        logger.info("downloaded the OULAD zip, sha256 %s", result.sha256)
    else:
        logger.info(
            "download skipped: the stored zip matches the manifest, sha256 %s", result.sha256
        )
    if result.converted_tables:
        logger.info("converted to Parquet: %s", ", ".join(result.converted_tables))
    else:
        logger.info("conversion skipped: every table is already in Parquet")


def _train(storage: ObjectStorage, model_version: str, now: Clock) -> None:
    model_path = f"models/risk/{model_version}/model.json"
    if storage.exists(model_path):
        raise CommandError(f"model version {model_version} already exists; choose a new name")
    try:
        raw_sha256 = current_raw_sha256(storage)
        tables = {
            table: read_curated_table(storage, raw_sha256, table)
            for table in ("studentInfo", "studentRegistration", "studentVle")
        }
    except (ManifestMissingError, FileNotFoundError) as error:
        raise CommandError(
            f"no OULAD data in the object storage ({error}); "
            "run `early-warning-ml ingest --source oulad` first"
        ) from error
    try:
        examples = build_training_examples(
            tables["studentInfo"], tables["studentRegistration"], tables["studentVle"]
        )
        result = train_risk_model(
            examples, model_version=model_version, trained_at=now(), raw_sha256=raw_sha256
        )
        # Both files are turned into JSON before either is written.
        metrics = json.dumps(result.metrics, indent=2, allow_nan=False) + "\n"
        model = to_json_bytes(result.model)
    except (UnknownFinalResultError, NoExamplesError, ValueError) as error:
        raise CommandError(str(error)) from error

    # The model file is written last: its presence marks a complete model version.
    storage.write_bytes(f"models/risk/{model_version}/metrics.json", metrics.encode("utf-8"))
    storage.write_bytes(model_path, model)
    overall = result.metrics["evaluation"]["overall"]
    logger.info(
        "wrote model version %s: %d training examples, evaluation ROC AUC %.3f, PR AUC %.3f",
        model_version,
        result.metrics["training"]["exampleCount"],
        overall["rocAuc"],
        overall["prAuc"],
    )
