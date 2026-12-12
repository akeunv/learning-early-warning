#!/usr/bin/env bash
# Creates the measurement database in the local compose PostgreSQL, applies the
# migrations and fills it with synthetic predictions
# (generate-prediction-data.sql). The application database is not touched.
#
# Purpose:    prepare the data for the at-risk learner query measurement.
# Parameters: COURSE_RUN_COUNT (default 50), ENROLLMENTS_PER_RUN (default
#             10000), WEEK_COUNT (default 10). Reads POSTGRES_PASSWORD from the
#             environment or .env. Needs `docker compose up` (postgres) and the
#             API image, which runs the migrations.
# Example:    bash scripts/measurement/prepare-database.sh
set -euo pipefail

cd "$(dirname "$0")/../.."

course_run_count="${COURSE_RUN_COUNT:-50}"
enrollments_per_run="${ENROLLMENTS_PER_RUN:-10000}"
week_count="${WEEK_COUNT:-10}"
database=learning_early_warning_measurement

if [[ -z "${POSTGRES_PASSWORD:-}" ]]; then
  POSTGRES_PASSWORD="$(sed -n 's/^POSTGRES_PASSWORD=//p' .env)"
fi

psql_in_container() {
  docker compose exec -T postgres psql --quiet -v ON_ERROR_STOP=1 -U app "$@"
}

exists="$(psql_in_container -d postgres -tAc \
  "select 1 from pg_database where datname = '${database}'")"
if [[ "${exists}" != "1" ]]; then
  psql_in_container -d postgres -c "create database ${database}"
fi

docker compose run --rm --no-deps \
  -e DATABASE_URL="postgres://app:${POSTGRES_PASSWORD}@postgres:5432/${database}" \
  migrate

start="$(date +%s)"
psql_in_container -d "${database}" \
  -v course_run_count="${course_run_count}" \
  -v enrollments_per_run="${enrollments_per_run}" \
  -v week_count="${week_count}" \
  -f - < scripts/measurement/generate-prediction-data.sql
echo "Generated in $(($(date +%s) - start)) s."
