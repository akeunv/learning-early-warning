// Fills the database with synthetic courses, learners and submissions.
//
// Purpose:    demo and measurement data. Leaves a database that has learners alone.
// Parameters: --learners <n>  learners to create (default 2000)
//             --seed <n>      random seed; the same seed gives the same rows (default 1)
//             --reset         empty the domain and aggregation tables first
//             Reads DATABASE_URL from the environment or a .env file.
// Example:    npm run seed --workspace services/api -- --learners 5000 --seed 7
import { ConsoleLogger } from '@nestjs/common';
import { parseArgs } from 'node:util';
import { loadDatabaseUrl } from '../config/app-config.js';
import { createDatabase } from '../database/database.module.js';
import { seedDatabase } from '../seed/seed-database.js';
import { generateSyntheticData } from '../seed/synthetic-data.js';

const logger = new ConsoleLogger('Seed', { json: true });

function parseInteger(name: string, value: string): number {
  if (!/^[0-9]+$/.test(value)) {
    throw new Error(`--${name} must be a non-negative integer.`);
  }
  return Number(value);
}

try {
  const { values } = parseArgs({
    options: {
      learners: { type: 'string', default: '2000' },
      seed: { type: 'string', default: '1' },
      reset: { type: 'boolean', default: false },
    },
  });
  const data = generateSyntheticData({
    learnerCount: parseInteger('learners', values.learners),
    seed: parseInteger('seed', values.seed),
  });

  const { pool, database } = createDatabase(loadDatabaseUrl());
  try {
    const outcome = await seedDatabase(database, data, { reset: values.reset });
    logger.log(
      outcome === 'inserted'
        ? `Inserted ${String(data.learners.length)} learners, ${String(data.enrollments.length)} enrollments and ${String(data.submissions.length)} submissions.`
        : 'Skipped: the database already has learners. Use --reset to replace them.',
    );
  } finally {
    await pool.end();
  }
} catch (error) {
  logger.error(
    'Seeding failed.',
    error instanceof Error ? error.stack : String(error),
  );
  process.exitCode = 1;
}
