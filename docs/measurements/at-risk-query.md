# At-risk learner query measurement

English | [한국어](at-risk-query.ko.md)

This measurement runs the index setups of [ADR 0027](../adr/0027-at-risk-learner-query-index.md) on
6 million synthetic risk predictions. The results before and after the chosen indexes are as
follows.

| Metric | Before the indexes | After the indexes |
| --- | ---: | ---: |
| Median execution time of the query | 522.5 ms | 0.067 ms |
| Median response time of the API | 540.0 ms | 2.6 ms |

## Environment

The measurement environment is as follows.

| Item | Value |
| --- | --- |
| Environment | Local Docker Compose of [Build and run](../../README.md#build-and-run) |
| PC | Intel Core i7-1360P, 31.6 GB of memory |
| Docker Desktop | 29.10.1, with 16 CPUs and 15.4 GiB of memory |
| PostgreSQL | 18.7, default settings (`shared_buffers` of 128 MB) |

The measurement uses the following three scripts in `scripts/measurement/`.

| Script | What it does |
| --- | --- |
| `prepare-database.sh` | Creates the measurement database `learning_early_warning_measurement` and loads synthetic data into it |
| `compare-indexes.mjs` | Measures the query execution time under each index setup |
| `measure-api-latency.mjs` | Measures the response time of the at-risk learner API |

## Data

With the default values of `prepare-database.sh`, the data is as follows.

| Item | Value |
| --- | --- |
| Course runs | 50 |
| Enrollments | 10,000 per course run |
| Prediction schedule | Once a week for each enrollment, for 10 weeks |
| Risk scores | Random numbers from a fixed seed |
| Model change | The last 2 weeks predicted again with a second model version |
| Prediction rows | 6,000,000 (`risk_prediction` takes 2,245 MiB) |
| Prediction runs | 600 |

So the last cutoff date holds predictions of both model versions, and the at-risk learner list must
show only the predictions of the second version, which ran later.

## Query measurement

For each setup, `compare-indexes.mjs` measures in the following steps.

1. In a transaction, it replaces the chosen indexes (migration `0003_at_risk_learner_indexes.sql`)
   with the setup's indexes.
2. It runs the API's SQL statement for the middle course run twice with the API's defaults (risk
   threshold 0.5, limit of 50 learners) to warm up.
3. Times vary from run to run, so it measures 31 runs with `EXPLAIN (ANALYZE, BUFFERS)`, and the
   table gives the values of the middle (16th) run.
4. It rolls the transaction back.

The results for each setup are as follows.

| Setup | Median | Pages read | Added index size | What the query reads |
| --- | ---: | ---: | ---: | --- |
| Unique index only | 522.5 ms | 287,341 | - | Sorts all 4,916 rows (risk score at or above the threshold of 0.5, 49.2% of 10,000 rows) |
| Composite index only | 0.080 ms | 61 | 442.1 MiB | All 600 prediction runs (8 pages), to find the latest run |
| Without model version + `prediction_run` index | 0.073 ms | 104 | 387.3 MiB | Rows of both model versions together, dropping 47 rows of the other version |
| With `INCLUDE` + `prediction_run` index | 0.052 ms | 10 | 1,038.5 MiB | The indexes only, with no rows of the table |
| Both indexes (chosen) | 0.067 ms | 56 | 442.2 MiB | 3 pages of the `prediction_run` index, the first 50 entries of the composite index and their rows in 53 pages |

- **Pages read**: 8 KB pages read by the median run.
- **Variation of times**: times under 0.1 ms move by 0.01 to 0.02 ms from one run of the script to
  the next, so the setups are compared by the pages read.
- **Null order**: the composite index sorts the risk score in descending order with nulls first, the
  same order as the query's `order by risk_score desc`. An index from Drizzle's `desc()` alone puts
  nulls last, and with that index the query did not stop after 50 rows but read and sorted all 4,916
  rows at or above the threshold.

The results above were measured on 2026-12-12, before the migration `0004_weekly_summary.sql` added
the table `weekly_summary`, which the query now left-joins
([ADR 0034](../adr/0034-weekly-summary-storage.md)). On 2026-12-13, `compare-indexes.mjs` ran again
after that migration, on the same data with no summary rows. With the chosen indexes, the query plan
stayed the same, and the median was 0.086 ms with 156 pages read. The 100 more pages come from one
lookup in the unique index of `weekly_summary` for each of the 50 listed learners.

## API response time

`measure-api-latency.mjs` measures as follows.

| Item | Value |
| --- | --- |
| Measured span | From the HTTP request to the JSON response (the time that a tutor waits for the list) |
| Request | `GET /course-runs/{courseRunId}/at-risk-learners?minRiskScore=0.5&limit=50` for the middle course run, one at a time |
| Count | 100 requests after 5 to warm up |
| Response | 50 learners each time |

The results are the median (p50) and the 95th percentile (p95) of the response time.

| Indexes | p50 | p95 |
| --- | ---: | ---: |
| Before: unique index only | 540.0 ms | 580.6 ms |
| After: both indexes | 2.6 ms | 3.6 ms |

After the indexes the query runs in less than 0.1 ms, so most of the 2.6 ms is spent outside the
query execution.

## Repeating the measurement

Run the commands at the repository root after `npm ci`, while the stack of
[Build and run](../../README.md#build-and-run) is running.

1. Create the measurement database, load synthetic data into it and compare the index setups. The
   first command took about 2 minutes. The data generation SQL empties the tables first, so it stops
   without doing anything when the database name does not end in `_measurement`.

   ```bash
   bash scripts/measurement/prepare-database.sh
   node scripts/measurement/compare-indexes.mjs
   ```

2. Run an API container connected to the measurement database. The container answers on port 3100.

   ```bash
   password="$(sed -n 's/^POSTGRES_PASSWORD=//p' .env)"
   docker compose run --rm --no-deps -p 127.0.0.1:3100:3000 \
     -e DATABASE_URL="postgres://app:${password}@postgres:5432/learning_early_warning_measurement" api
   ```

3. In another terminal, drop the indexes and measure the API response time, then create the
   indexes again from the migration file and measure once more.

   ```bash
   docker compose exec -T postgres psql -U app -d learning_early_warning_measurement \
     -c 'drop index risk_prediction_at_risk_learner_list_index' \
     -c 'drop index prediction_run_latest_index'
   node scripts/measurement/measure-api-latency.mjs
   docker compose exec -T postgres psql -U app -d learning_early_warning_measurement \
     -f - < services/api/drizzle/0003_at_risk_learner_indexes.sql
   node scripts/measurement/measure-api-latency.mjs
   ```

`compare-indexes.mjs` reads the following environment variables.

| Variable | Default | Description |
| --- | --- | --- |
| `RUNS` | 31 | Number of measured runs for each setup |
| `PLAN_DIR` | - | Folder to save the query plan of each setup to |

## Scope of the measurement

- The values come from one PC and synthetic data.
- They show the differences between the index setups, and the API before and after the indexes with
  one request at a time.
- They are not the response times or the throughput of a deployed environment.
