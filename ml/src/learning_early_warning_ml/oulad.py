"""OULAD ingestion (ADR 0018): the raw zip named by its hash, and one Parquet file per table."""

import hashlib
import http.client
import io
import json
import re
import urllib.error
import urllib.request
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import IO

import pandas as pd
import pyarrow as pa
import pyarrow.csv as pa_csv
import pyarrow.parquet as pq

from learning_early_warning_ml.storage import ObjectStorage
from learning_early_warning_ml.timestamps import to_rfc3339

OULAD_URL = (
    "https://archive.ics.uci.edu/static/public/349/open+university+learning+analytics+dataset.zip"
)
MANIFEST_PATH = "raw/oulad/manifest.json"
TABLES = (
    "assessments",
    "courses",
    "studentAssessment",
    "studentInfo",
    "studentRegistration",
    "studentVle",
    "vle",
)
DOWNLOAD_TIMEOUT_SECONDS = 120

_STRING = pa.string()
_INT32 = pa.int32()
_COURSE_RUN_COLUMNS = {"code_module": _STRING, "code_presentation": _STRING}
# The columns of each table, in file order, with the type each column is read as.
_COLUMNS: dict[str, dict[str, pa.DataType]] = {
    "assessments": {
        **_COURSE_RUN_COLUMNS,
        "id_assessment": _INT32,
        "assessment_type": _STRING,
        "date": _INT32,
        "weight": pa.float64(),
    },
    "courses": {**_COURSE_RUN_COLUMNS, "module_presentation_length": _INT32},
    "studentAssessment": {
        "id_assessment": _INT32,
        "id_student": _INT32,
        "date_submitted": _INT32,
        "is_banked": _INT32,
        "score": pa.float64(),
    },
    "studentInfo": {
        **_COURSE_RUN_COLUMNS,
        "id_student": _INT32,
        "gender": _STRING,
        "region": _STRING,
        "highest_education": _STRING,
        "imd_band": _STRING,
        "age_band": _STRING,
        "num_of_prev_attempts": _INT32,
        "studied_credits": _INT32,
        "disability": _STRING,
        "final_result": _STRING,
    },
    "studentRegistration": {
        **_COURSE_RUN_COLUMNS,
        "id_student": _INT32,
        "date_registration": _INT32,
        "date_unregistration": _INT32,
    },
    "studentVle": {
        **_COURSE_RUN_COLUMNS,
        "id_student": _INT32,
        "id_site": _INT32,
        "date": _INT32,
        "sum_click": _INT32,
    },
    "vle": {
        "id_site": _INT32,
        **_COURSE_RUN_COLUMNS,
        "activity_type": _STRING,
        "week_from": _INT32,
        "week_to": _INT32,
    },
}
# Integer columns may hold missing values, so they are read into pandas' nullable integer type.
_PANDAS_TYPES = {_INT32: pd.Int32Dtype()}

Download = Callable[[str], bytes]
Clock = Callable[[], datetime]


class OuladFormatError(ValueError):
    """The zip lacks a table, or a table does not have the expected columns."""


class ManifestMissingError(LookupError):
    """No usable manifest: the ingestion has not run in this object storage, or the manifest is
    damaged."""


@dataclass(frozen=True)
class IngestResult:
    sha256: str
    downloaded: bool
    converted_tables: tuple[str, ...]


def raw_zip_path(sha256: str) -> str:
    return f"raw/oulad/{sha256}.zip"


def curated_table_path(sha256: str, table: str) -> str:
    return f"curated/oulad/{sha256}/{table}.parquet"


class HttpsOnlyRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Follows a redirect only to another HTTPS URL, so a download that starts over HTTPS stays on
    HTTPS."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: IO[bytes],
        code: int,
        msg: str,
        headers: http.client.HTTPMessage,
        newurl: str,
    ) -> urllib.request.Request | None:
        if not newurl.startswith("https://"):
            raise urllib.error.URLError(f"redirect to a URL that is not an HTTPS URL: {newurl}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download_over_https(url: str) -> bytes:
    if not url.startswith("https://"):
        raise ValueError(f"not an HTTPS URL: {url}")
    opener = urllib.request.build_opener(HttpsOnlyRedirectHandler)
    with opener.open(url, timeout=DOWNLOAD_TIMEOUT_SECONDS) as response:
        content: bytes = response.read()
    return content


def ingest_oulad(storage: ObjectStorage, download: Download, now: Clock) -> IngestResult:
    """Downloads the zip unless the manifest's zip is stored with a matching hash, then converts
    each table whose Parquet file does not exist yet."""
    zip_bytes = _stored_zip(storage)
    downloaded = zip_bytes is None
    if zip_bytes is None:
        zip_bytes = download(OULAD_URL)
        if not zipfile.is_zipfile(io.BytesIO(zip_bytes)):
            raise OuladFormatError(f"the download from {OULAD_URL} is not a zip")
        sha256 = hashlib.sha256(zip_bytes).hexdigest()
        storage.write_bytes(raw_zip_path(sha256), zip_bytes)
        manifest = {
            "url": OULAD_URL,
            "sha256": sha256,
            "sizeBytes": len(zip_bytes),
            "downloadedAt": to_rfc3339(now()),
        }
        storage.write_bytes(MANIFEST_PATH, json.dumps(manifest, indent=2).encode("utf-8"))
    else:
        sha256 = hashlib.sha256(zip_bytes).hexdigest()

    missing = tuple(
        table for table in TABLES if not storage.exists(curated_table_path(sha256, table))
    )
    if missing:
        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as archive:
            for table in missing:
                parquet = _convert_table(archive, table)
                storage.write_bytes(curated_table_path(sha256, table), parquet)
    return IngestResult(sha256=sha256, downloaded=downloaded, converted_tables=missing)


def current_raw_sha256(storage: ObjectStorage) -> str:
    """The SHA-256 hash of the zip that the manifest names."""
    if not storage.exists(MANIFEST_PATH):
        raise ManifestMissingError(f"no {MANIFEST_PATH} in the object storage")
    try:
        sha256 = json.loads(storage.read_bytes(MANIFEST_PATH))["sha256"]
    except (ValueError, KeyError, TypeError) as error:
        raise ManifestMissingError(f"{MANIFEST_PATH} cannot be read: {error!r}") from error
    if not isinstance(sha256, str) or re.fullmatch(r"[0-9a-f]{64}", sha256) is None:
        raise ManifestMissingError(f"{MANIFEST_PATH} has no valid sha256: {sha256!r}")
    return sha256


def read_curated_table(storage: ObjectStorage, sha256: str, table: str) -> pd.DataFrame:
    parquet = pq.read_table(io.BytesIO(storage.read_bytes(curated_table_path(sha256, table))))
    frame: pd.DataFrame = parquet.to_pandas(types_mapper=_PANDAS_TYPES.get)
    return frame


def _stored_zip(storage: ObjectStorage) -> bytes | None:
    """The zip that the manifest names, if it is stored and its hash matches."""
    try:
        sha256 = current_raw_sha256(storage)
    except ManifestMissingError:
        return None
    path = raw_zip_path(sha256)
    if not storage.exists(path):
        return None
    zip_bytes = storage.read_bytes(path)
    return zip_bytes if hashlib.sha256(zip_bytes).hexdigest() == sha256 else None


def _convert_table(archive: zipfile.ZipFile, table: str) -> bytes:
    """The table's CSV in the zip as Parquet, with the fixed column types."""
    columns = _COLUMNS[table]
    name = f"{table}.csv"
    if name not in archive.namelist():
        raise OuladFormatError(f"the zip has no {name}")
    with archive.open(name) as csv_file:
        header = csv_file.readline().decode("utf-8").strip().replace('"', "").split(",")
    if header != list(columns):
        raise OuladFormatError(f"{name} has the columns {header}, expected {list(columns)}")
    with archive.open(name) as csv_file:
        try:
            parsed = pa_csv.read_csv(
                csv_file,
                convert_options=pa_csv.ConvertOptions(
                    column_types=columns,
                    null_values=["?", ""],
                    strings_can_be_null=True,
                ),
            )
        except pa.ArrowInvalid as error:
            raise OuladFormatError(f"{name} could not be read: {error}") from error
    buffer = io.BytesIO()
    pq.write_table(parsed, buffer)
    return buffer.getvalue()
