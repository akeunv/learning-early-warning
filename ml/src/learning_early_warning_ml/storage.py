"""Object storage: files stored and read by path. The only implementation is a local folder."""

import os
import tempfile
from pathlib import Path
from typing import Protocol


class ObjectStorage(Protocol):
    def read_bytes(self, path: str) -> bytes: ...

    def write_bytes(self, path: str, data: bytes) -> None: ...

    def exists(self, path: str) -> bool: ...


class InvalidStoragePathError(ValueError):
    """The path is absolute or leads outside the storage root."""


class LocalFolderStorage:
    """Object storage in a local folder. Paths are relative, with forward slashes."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def read_bytes(self, path: str) -> bytes:
        return self._resolve(path).read_bytes()

    def write_bytes(self, path: str, data: bytes) -> None:
        """Writes to a temporary file and then renames it, so no partial file has the final name."""
        target = self._resolve(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        file_descriptor, temporary_name = tempfile.mkstemp(
            dir=target.parent, prefix=f".{target.name}.", suffix=".tmp"
        )
        try:
            with os.fdopen(file_descriptor, "wb") as temporary_file:
                temporary_file.write(data)
            os.replace(temporary_name, target)
        except BaseException:
            Path(temporary_name).unlink(missing_ok=True)
            raise

    def exists(self, path: str) -> bool:
        return self._resolve(path).is_file()

    def _resolve(self, path: str) -> Path:
        parts = path.split("/")
        # Windows drops a trailing dot or space from a name, so "v1." would name the folder "v1".
        if any(
            part in ("", ".", "..") or "\\" in part or ":" in part or part.endswith((".", " "))
            for part in parts
        ):
            raise InvalidStoragePathError(f"not a relative storage path: {path!r}")
        return self._root.joinpath(*parts)
