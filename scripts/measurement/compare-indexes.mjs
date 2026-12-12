// Runs the at-risk learner query under each index candidate and prints the
// median execution time, the buffers it read and the plan
// (docs/measurements/at-risk-query.md). Each candidate runs in a transaction
// that drops the tuning indexes of migration 0003, creates the candidate's
// indexes, measures and rolls back, so the database ends as it started.
//
// Purpose:    choose the tuning index for the at-risk learner query (ADR 0027).
// Parameters: MEASUREMENT_DATABASE_URL (default: the local compose measurement
//             database, password from POSTGRES_PASSWORD or .env), RUNS
//             (default 31), PLAN_DIR (default: none; when set, writes each
//             candidate's median plan there as text).
//             Needs data from prepare-database.sh.
// Guard:      refuses any database whose name does not end in _measurement,
//             because each candidate locks the tables while it runs.
// Example:    node scripts/measurement/compare-indexes.mjs
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { AT_RISK_LEARNER_QUERY } from '../../services/api/src/at-risk-learners/at-risk-learners.query.ts';

const MIN_RISK_SCORE = 0.5;
const LIMIT = 50;
const WARM_UP_RUNS = 2;
const runs = Number(process.env.RUNS ?? 31);
const planDirectory = process.env.PLAN_DIR;

// The tuning indexes of migration 0003 (ADR 0027), which the measurement
// database has after prepare-database.sh.
const MIGRATION_INDEXES = [
  'risk_prediction_at_risk_learner_list_index',
  'prediction_run_latest_index',
];

const PREDICTION_RUN_INDEX = `create index measure_prediction_run_latest
  on prediction_run (course_run_id, as_of_date desc, finished_at desc, id desc)`;

const COMPOSITE_INDEX = `create index measure_risk_prediction_list
  on risk_prediction (course_run_id, as_of_date, model_version, risk_score desc, learner_id)`;

// The variants of the composite index are measured with the prediction_run
// index, so that they differ from the chosen setup in one index only.
const candidates = [
  { name: 'unique-only', indexes: [] },
  { name: 'composite-only', indexes: [COMPOSITE_INDEX] },
  {
    name: 'without-model-version',
    indexes: [
      `create index measure_risk_prediction_list
        on risk_prediction (course_run_id, as_of_date, risk_score desc, learner_id)`,
      PREDICTION_RUN_INDEX,
    ],
  },
  {
    name: 'with-include',
    indexes: [
      `${COMPOSITE_INDEX} include (enrollment_id, risk_reasons)`,
      PREDICTION_RUN_INDEX,
    ],
  },
  // The setup of migration 0003 (ADR 0027).
  { name: 'both-indexes', indexes: [COMPOSITE_INDEX, PREDICTION_RUN_INDEX] },
];

async function databaseUrl() {
  if (process.env.MEASUREMENT_DATABASE_URL) {
    return process.env.MEASUREMENT_DATABASE_URL;
  }
  let password = process.env.POSTGRES_PASSWORD;
  if (!password) {
    const environment = await readFile('.env', 'utf8');
    password = /^POSTGRES_PASSWORD=(.*)$/m.exec(environment)?.[1];
  }
  if (!password) {
    throw new Error('Set POSTGRES_PASSWORD or MEASUREMENT_DATABASE_URL.');
  }
  return `postgres://app:${password}@127.0.0.1:5432/learning_early_warning_measurement`;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function explain(client, courseRunId) {
  const { rows } = await client.query(
    `explain (analyze, buffers, format json) ${AT_RISK_LEARNER_QUERY}`,
    [courseRunId, MIN_RISK_SCORE, LIMIT],
  );
  const [result] = rows[0]['QUERY PLAN'];
  return {
    executionMs: result['Execution Time'],
    sharedHit: result.Plan['Shared Hit Blocks'],
    sharedRead: result.Plan['Shared Read Blocks'],
  };
}

async function textPlan(client, courseRunId) {
  const { rows } = await client.query(
    `explain (analyze, buffers, costs off, summary on) ${AT_RISK_LEARNER_QUERY}`,
    [courseRunId, MIN_RISK_SCORE, LIMIT],
  );
  return rows.map((row) => row['QUERY PLAN']).join('\n');
}

async function measure(client, candidate, courseRunId) {
  await client.query('begin');
  try {
    return await measureInTransaction(client, candidate, courseRunId);
  } finally {
    await client.query('rollback');
  }
}

async function measureInTransaction(client, candidate, courseRunId) {
  for (const name of MIGRATION_INDEXES) {
    await client.query(`drop index if exists ${name}`);
  }
  for (const statement of candidate.indexes) {
    await client.query(statement);
  }
  await client.query('analyze risk_prediction, prediction_run');
  const { rows: sizeRows } = await client.query(
    `select coalesce(sum(pg_relation_size(indexrelid)), 0)::bigint as bytes
     from pg_stat_user_indexes where indexrelname like 'measure\\_%'`,
  );
  for (let run = 0; run < WARM_UP_RUNS; run += 1) {
    await explain(client, courseRunId);
  }
  const samples = [];
  for (let run = 0; run < runs; run += 1) {
    samples.push(await explain(client, courseRunId));
  }
  const medianMs = median(samples.map((sample) => sample.executionMs));
  const middle = samples.find((sample) => sample.executionMs === medianMs);
  if (planDirectory) {
    await writeFile(
      path.join(planDirectory, `${candidate.name}.txt`),
      `${await textPlan(client, courseRunId)}\n`,
    );
  }
  return {
    candidate: candidate.name,
    medianMs,
    minMs: Math.min(...samples.map((sample) => sample.executionMs)),
    maxMs: Math.max(...samples.map((sample) => sample.executionMs)),
    sharedHit: middle.sharedHit,
    sharedRead: middle.sharedRead,
    indexMiB: Number(sizeRows[0].bytes) / 1024 / 1024,
  };
}

const client = new pg.Client({ connectionString: await databaseUrl() });
await client.connect();
try {
  // Each candidate drops the migration's indexes and locks the tables until it
  // rolls back, so the script runs only on a measurement database.
  const {
    rows: [{ name: databaseName }],
  } = await client.query('select current_database() as name');
  if (!databaseName.endsWith('_measurement')) {
    throw new Error(
      `Run this only on a database whose name ends in _measurement, not ${databaseName}.`,
    );
  }
  if (planDirectory) {
    await mkdir(planDirectory, { recursive: true });
  }
  // The middle course run, so that its rows sit neither first nor last.
  const { rows: courseRuns } = await client.query(
    `select id from course_run order by code
     offset (select count(*) / 2 from course_run) limit 1`,
  );
  const courseRunId = courseRuns[0].id;
  // Sets the visibility map as autovacuum would, so that an index-only scan
  // is possible where an index covers the query.
  await client.query('vacuum (analyze) risk_prediction, prediction_run');
  const { rows: counts } = await client.query(
    `select (select count(*) from risk_prediction) as predictions,
            (select count(*) from prediction_run) as prediction_runs,
            current_setting('server_version') as server_version`,
  );
  console.log(
    `PostgreSQL ${counts[0].server_version}, ${counts[0].predictions} predictions, ` +
      `${counts[0].prediction_runs} prediction runs, course run ${courseRunId}, ` +
      `minRiskScore ${MIN_RISK_SCORE}, limit ${LIMIT}, ${runs} runs after ${WARM_UP_RUNS} warm-up runs.`,
  );
  console.log(
    '| candidate | median ms | min ms | max ms | shared hit | shared read | index MiB |',
  );
  console.log('|---|---:|---:|---:|---:|---:|---:|');
  for (const candidate of candidates) {
    const result = await measure(client, candidate, courseRunId);
    console.log(
      `| ${result.candidate} | ${result.medianMs.toFixed(3)} | ${result.minMs.toFixed(3)} | ` +
        `${result.maxMs.toFixed(3)} | ${result.sharedHit} | ${result.sharedRead} | ` +
        `${result.indexMiB.toFixed(1)} |`,
    );
  }
} finally {
  await client.end();
}
