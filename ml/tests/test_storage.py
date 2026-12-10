from pathlib import Path

import pytest

from learning_early_warning_ml.storage import InvalidStoragePathError, LocalFolderStorage


def test_write_then_read_returns_the_same_bytes(storage: LocalFolderStorage) -> None:
    storage.write_bytes("raw/oulad/file.bin", b"\x00\x01data")

    assert storage.read_bytes("raw/oulad/file.bin") == b"\x00\x01data"


def test_exists_is_true_only_after_a_write(storage: LocalFolderStorage) -> None:
    assert not storage.exists("models/risk/v1/model.json")

    storage.write_bytes("models/risk/v1/model.json", b"{}")

    assert storage.exists("models/risk/v1/model.json")


def test_write_replaces_the_file_and_leaves_no_temporary_file(tmp_path: Path) -> None:
    storage = LocalFolderStorage(tmp_path)

    storage.write_bytes("a/b.txt", b"first")
    storage.write_bytes("a/b.txt", b"second")

    assert storage.read_bytes("a/b.txt") == b"second"
    assert [path.name for path in (tmp_path / "a").iterdir()] == ["b.txt"]


def test_read_of_a_missing_path_raises(storage: LocalFolderStorage) -> None:
    with pytest.raises(FileNotFoundError):
        storage.read_bytes("missing.json")


@pytest.mark.parametrize(
    "path",
    ["../outside.txt", "a/../../outside.txt", "/absolute.txt", "", "models/v1./model.json", "a /b"],
)
def test_paths_outside_the_root_are_rejected(storage: LocalFolderStorage, path: str) -> None:
    with pytest.raises(InvalidStoragePathError):
        storage.write_bytes(path, b"x")
    with pytest.raises(InvalidStoragePathError):
        storage.exists(path)
