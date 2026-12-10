import json
import urllib.error
from pathlib import Path

import pytest
from conftest import CONTRACT_DIR, FakeDownload, failing_download, fixed_clock
from jsonschema import Draft202012Validator

from learning_early_warning_ml import __version__
from learning_early_warning_ml.cli import REPOSITORY_ROOT, load_settings, main


def test_version_prints_the_package_version(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exit_info:
        main(["--version"])

    assert exit_info.value.code == 0
    assert capsys.readouterr().out == f"early-warning-ml {__version__}\n"


def test_a_command_is_required() -> None:
    with pytest.raises(SystemExit) as exit_info:
        main([])

    assert exit_info.value.code == 2


def test_settings_default_to_the_data_folder_at_the_repository_root(tmp_path: Path) -> None:
    settings = load_settings({}, tmp_path / "missing.env")

    assert settings.object_storage_dir == REPOSITORY_ROOT / "data"


def test_dotenv_overrides_the_default_and_the_environment_overrides_dotenv(tmp_path: Path) -> None:
    dotenv = tmp_path / ".env"
    dotenv.write_text("OBJECT_STORAGE_DIR=/from/dotenv\n", encoding="utf-8")

    assert load_settings({}, dotenv).object_storage_dir == Path("/from/dotenv")
    assert load_settings({"OBJECT_STORAGE_DIR": "/from/env"}, dotenv).object_storage_dir == Path(
        "/from/env"
    )


def test_a_relative_folder_is_relative_to_the_repository_root(tmp_path: Path) -> None:
    settings = load_settings({"OBJECT_STORAGE_DIR": "other-data"}, tmp_path / "missing.env")

    assert settings.object_storage_dir == REPOSITORY_ROOT / "other-data"


@pytest.fixture
def storage_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "storage"
    monkeypatch.setenv("OBJECT_STORAGE_DIR", str(directory))
    return directory


def test_ingest_then_train_writes_a_model_version(
    storage_dir: Path, oulad_zip: bytes, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO")
    assert (
        main(["ingest", "--source", "oulad"], download=FakeDownload(oulad_zip), now=fixed_clock)
        == 0
    )
    assert main(["ingest", "--source", "oulad"], download=failing_download, now=fixed_clock) == 0
    assert "download skipped" in caplog.text

    assert main(["train", "--model-version", "test-1"], now=fixed_clock) == 0

    model_dir = storage_dir / "models" / "risk" / "test-1"
    model = json.loads((model_dir / "model.json").read_text(encoding="utf-8"))
    schema = json.loads((CONTRACT_DIR / "v1.schema.json").read_text(encoding="utf-8"))
    assert list(Draft202012Validator(schema).iter_errors(model)) == []
    assert model["modelVersion"] == "test-1"
    metrics = json.loads((model_dir / "metrics.json").read_text(encoding="utf-8"))
    assert metrics["modelVersion"] == "test-1"


def test_an_existing_model_version_is_not_overwritten(
    storage_dir: Path, oulad_zip: bytes, capsys: pytest.CaptureFixture[str]
) -> None:
    main(["ingest", "--source", "oulad"], download=FakeDownload(oulad_zip), now=fixed_clock)
    main(["train", "--model-version", "test-1"], now=fixed_clock)
    model_file = storage_dir / "models" / "risk" / "test-1" / "model.json"
    before = model_file.read_bytes()

    exit_code = main(["train", "--model-version", "test-1"], now=fixed_clock)

    assert exit_code == 1
    assert "already exists" in capsys.readouterr().err
    assert model_file.read_bytes() == before


def test_train_before_ingest_fails_with_a_message(
    storage_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    exit_code = main(["train", "--model-version", "test-1"], now=fixed_clock)

    assert exit_code == 1
    assert "ingest" in capsys.readouterr().err


@pytest.mark.parametrize("name", ["Model-1", "../escape", "a" * 64, "v1."])
def test_an_invalid_model_version_name_is_rejected(name: str) -> None:
    with pytest.raises(SystemExit) as exit_info:
        main(["train", "--model-version", name])

    assert exit_info.value.code == 2


def test_a_network_failure_is_reported_in_one_line(
    storage_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    def unreachable(url: str) -> bytes:
        raise urllib.error.URLError("no route to host")

    exit_code = main(["ingest", "--source", "oulad"], download=unreachable, now=fixed_clock)

    assert exit_code == 1
    assert "no route to host" in capsys.readouterr().err
