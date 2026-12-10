# ADR 0018: OULAD ingestion - the raw zip named by its hash, and one Parquet file per table

English | [한국어](0018-oulad-ingestion.ko.md)

- Status: Accepted
- Date: 2026-12-10

## Context

Training the risk model needs the Open University Learning Analytics Dataset (OULAD). The OULAD
ingestion is the command-line step that brings this dataset into the project.

- The dataset is published on the UCI Machine Learning Repository as one zip file of seven CSV
  tables.
- According to the UCI page on 10 December 2026, the largest table, `studentVle`, is 432.8 MB as
  CSV.
- The dataset's license, CC BY 4.0, allows copies, but the repository keeps only the code that
  downloads the dataset.

The way the dataset is downloaded and stored therefore has to meet these conditions:

1. Running the ingestion command again gives the same result and does not download or convert again
   what is already stored (idempotent).
2. The downloaded file is kept unchanged, so every later step can be traced and rebuilt from it.
3. The training step reads the tables with their column types, without parsing the CSV text again.
4. The data stays outside the repository, and the storage location can later move to a cloud object
   store without any change to the ingestion code or the training code.

## Decision

The ingestion command keeps the downloaded zip unchanged, and converts each of the seven tables in
the zip to a **Parquet** file, a file format that stores a table by column together with each
column's type. The training step reads these Parquet files, not the zip.

- The zip is stored in the `raw` folder of the object store, under the name of its SHA-256 hash.
- The Parquet files are written to the `curated` folder.

The following table compares this choice with the other ways that were considered against
conditions 1 to 4.

| Condition | Raw zip by hash and Parquet tables (chosen) | Read the CSV files from the zip | Load the tables into PostgreSQL |
| --- | --- | --- | --- |
| 1. Idempotent | Yes | Yes | Yes, with extra checks for loaded rows |
| 2. Original kept | Yes | Yes | No: only the loaded rows |
| 3. Typed columns for training | Yes | No: each run parses text and guesses types | Yes |
| 4. Outside the repository, movable | Yes | Yes | No: training then depends on the database |

### Storage location

The ingestion runs with the command `early-warning-ml ingest --source oulad`.

The object store is where the ingestion command stores and reads files by path. This project
implements the object store as a local folder.

- By default the folder is the `data` folder at the repository root, which git ignores.
- If the `OBJECT_STORAGE_DIR` setting is present, the folder in that setting is used.

The following table lists the paths in the object store and what each path holds.

| Path | Contents |
| --- | --- |
| `raw/oulad/<sha256>.zip` | The zip as downloaded from the UCI page |
| `raw/oulad/manifest.json` | The manifest: the download URL, the SHA-256 hash, the size in bytes and the download time |
| `curated/oulad/<sha256>/<table>.parquet` | One file for each of the seven tables, such as `studentVle.parquet` |

### Ingestion steps

The ingestion runs in two steps:

1. **Download**: When the zip that the manifest names is in the `raw` folder and its hash matches
   the value recorded in the manifest, the download is skipped. Otherwise the zip is downloaded over
   HTTPS, its hash is computed, the zip is stored under that hash, and a new manifest is written.
2. **Conversion**: Each table's CSV is read from the zip with a fixed type for each column. Empty or
   `?` values become missing values.
   - The Parquet files are stored in the `curated/oulad/<sha256>/` folder, named by the hash of the
     zip, so the zip that each file came from is known.
   - A table whose Parquet file already exists is not converted again.

Both steps first write each file under a temporary name and then rename it to the final name. Even
if a run is interrupted, no partial file is therefore left under the final name.

## Consequences

- When the hash of the stored zip matches the manifest's hash, a second run neither downloads nor
  converts anything. Because each zip is stored under its hash, the training step can also record
  exactly which zip it trained on.
- When the zip that the manifest names is already stored, the ingestion command does not contact the
  UCI page. A change to the zip on the UCI page is therefore neither checked for nor downloaded.
- To get a new zip, delete the manifest and run the ingestion command again. If the downloaded zip
  differs from the earlier one, the ingestion stores it under its new hash and writes its tables to
  the `curated` folder named by the same hash. The manifest then names the new zip, and the old zip
  and the old Parquet files stay where they were.
- The first run needs network access to the UCI page and downloads the zip, about 44.6 MB according
  to the size that the UCI page showed on 10 December 2026.
- Moving the storage location to a cloud object store needs a second implementation of the object
  store, for the cloud, that uses the same paths as the local folder implementation. The ingestion
  code and the training code store and read files only by path, so moving the storage location needs
  no change to them.
