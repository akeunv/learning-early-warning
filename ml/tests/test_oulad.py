import hashlib
import http.client
import io
import json
import urllib.error
import urllib.request
import zipfile

import pandas as pd
import pytest
from conftest import FIXED_NOW, FakeDownload, failing_download, fixed_clock

from learning_early_warning_ml.oulad import (
    MANIFEST_PATH,
    OULAD_URL,
    TABLES,
    HttpsOnlyRedirectHandler,
    ManifestMissingError,
    OuladFormatError,
    curated_table_path,
    current_raw_sha256,
    download_over_https,
    ingest_oulad,
    raw_zip_path,
    read_curated_table,
)
from learning_early_warning_ml.storage import LocalFolderStorage


def test_first_run_downloads_stores_the_zip_and_converts_every_table(
    storage: LocalFolderStorage, oulad_zip: bytes
) -> None:
    download = FakeDownload(oulad_zip)
    sha256 = hashlib.sha256(oulad_zip).hexdigest()

    result = ingest_oulad(storage, download, fixed_clock)

    assert download.urls == [OULAD_URL]
    assert result.sha256 == sha256
    assert result.downloaded
    assert sorted(result.converted_tables) == sorted(TABLES)
    assert storage.read_bytes(raw_zip_path(sha256)) == oulad_zip
    for table in TABLES:
        assert storage.exists(curated_table_path(sha256, table))


def test_manifest_records_the_download(storage: LocalFolderStorage, oulad_zip: bytes) -> None:
    ingest_oulad(storage, FakeDownload(oulad_zip), fixed_clock)

    manifest = json.loads(storage.read_bytes(MANIFEST_PATH))

    assert manifest == {
        "url": OULAD_URL,
        "sha256": hashlib.sha256(oulad_zip).hexdigest(),
        "sizeBytes": len(oulad_zip),
        "downloadedAt": FIXED_NOW.isoformat().replace("+00:00", "Z"),
    }
    assert current_raw_sha256(storage) == manifest["sha256"]


def test_second_run_neither_downloads_nor_converts(
    storage: LocalFolderStorage, oulad_zip: bytes
) -> None:
    ingest_oulad(storage, FakeDownload(oulad_zip), fixed_clock)

    result = ingest_oulad(storage, failing_download, fixed_clock)

    assert not result.downloaded
    assert result.converted_tables == ()


def test_a_stored_zip_with_a_wrong_hash_is_downloaded_again(
    storage: LocalFolderStorage, oulad_zip: bytes
) -> None:
    first = ingest_oulad(storage, FakeDownload(oulad_zip), fixed_clock)
    storage.write_bytes(raw_zip_path(first.sha256), b"damaged")
    download = FakeDownload(oulad_zip)

    result = ingest_oulad(storage, download, fixed_clock)

    assert download.urls == [OULAD_URL]
    assert result.downloaded
    assert storage.read_bytes(raw_zip_path(first.sha256)) == oulad_zip


def test_only_a_missing_table_is_converted_again(
    tmp_path_factory: pytest.TempPathFactory, oulad_zip: bytes
) -> None:
    root = tmp_path_factory.mktemp("storage")
    storage = LocalFolderStorage(root)
    first = ingest_oulad(storage, FakeDownload(oulad_zip), fixed_clock)
    (root / curated_table_path(first.sha256, "vle")).unlink()

    result = ingest_oulad(storage, failing_download, fixed_clock)

    assert result.converted_tables == ("vle",)


def test_question_marks_become_missing_values_and_columns_keep_their_types(
    storage: LocalFolderStorage, oulad_zip: bytes
) -> None:
    sha256 = ingest_oulad(storage, FakeDownload(oulad_zip), fixed_clock).sha256

    registration = read_curated_table(storage, sha256, "studentRegistration")
    vle = read_curated_table(storage, sha256, "studentVle")
    info = read_curated_table(storage, sha256, "studentInfo")

    assert registration["date_unregistration"].isna().any()
    assert registration["date_unregistration"].notna().any()
    assert pd.api.types.is_integer_dtype(registration["date_unregistration"])
    assert pd.api.types.is_integer_dtype(vle["date"])
    assert pd.api.types.is_integer_dtype(vle["sum_click"])
    assert (vle["date"] < 0).any()
    assert info["imd_band"].isna().sum() > 0
    assert set(info["final_result"]) == {"Distinction", "Pass", "Fail", "Withdrawn"}


def _rewrite_zip(original: bytes, replace: dict[str, bytes | None]) -> bytes:
    buffer = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(original)) as source,
        zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as target,
    ):
        for name in source.namelist():
            if name not in replace:
                target.writestr(name, source.read(name))
            elif replace[name] is not None:
                target.writestr(name, replace[name])  # type: ignore[arg-type]
    return buffer.getvalue()


def test_a_missing_table_in_the_zip_is_an_error(
    storage: LocalFolderStorage, oulad_zip: bytes
) -> None:
    broken = _rewrite_zip(oulad_zip, {"courses.csv": None})

    with pytest.raises(OuladFormatError, match="courses"):
        ingest_oulad(storage, FakeDownload(broken), fixed_clock)


def test_unexpected_columns_are_an_error(storage: LocalFolderStorage, oulad_zip: bytes) -> None:
    broken = _rewrite_zip(
        oulad_zip,
        {"courses.csv": b'"code_module","code_presentation","length"\r\n"AAA","2013J","268"\r\n'},
    )

    with pytest.raises(OuladFormatError, match="courses"):
        ingest_oulad(storage, FakeDownload(broken), fixed_clock)


def test_a_download_that_is_not_a_zip_is_an_error_and_is_not_stored(
    storage: LocalFolderStorage,
) -> None:
    with pytest.raises(OuladFormatError, match="not a zip"):
        ingest_oulad(storage, FakeDownload(b"<html>Service unavailable</html>"), fixed_clock)

    assert not storage.exists(MANIFEST_PATH)


@pytest.mark.parametrize("manifest", [b"{not json", b"{}", b'{"sha256": 1}'])
def test_a_damaged_manifest_is_downloaded_again(
    storage: LocalFolderStorage, oulad_zip: bytes, manifest: bytes
) -> None:
    storage.write_bytes(MANIFEST_PATH, manifest)
    download = FakeDownload(oulad_zip)

    result = ingest_oulad(storage, download, fixed_clock)

    assert result.downloaded
    assert current_raw_sha256(storage) == hashlib.sha256(oulad_zip).hexdigest()


def test_without_a_manifest_the_raw_hash_is_unknown(storage: LocalFolderStorage) -> None:
    with pytest.raises(ManifestMissingError):
        current_raw_sha256(storage)


def test_a_download_url_that_is_not_https_is_refused() -> None:
    with pytest.raises(ValueError, match="not an HTTPS URL"):
        download_over_https("http://example.org/oulad.zip")


def test_a_redirect_to_a_url_that_is_not_https_is_refused() -> None:
    request = urllib.request.Request("https://example.org/oulad.zip")

    with pytest.raises(urllib.error.URLError, match="not an HTTPS URL"):
        HttpsOnlyRedirectHandler().redirect_request(
            request,
            io.BytesIO(),
            302,
            "Found",
            http.client.HTTPMessage(),
            "http://example.org/a.zip",
        )


def test_a_redirect_to_another_https_url_is_followed() -> None:
    request = urllib.request.Request("https://example.org/oulad.zip")

    redirected = HttpsOnlyRedirectHandler().redirect_request(
        request, io.BytesIO(), 302, "Found", http.client.HTTPMessage(), "https://example.net/a.zip"
    )

    assert redirected is not None
    assert redirected.full_url == "https://example.net/a.zip"
