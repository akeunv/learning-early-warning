import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import { createDatabase } from './database.module.js';

// The SQL files sit in services/api/drizzle, two levels above both
// src/database (tests) and dist/database (the built image).
const MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../../drizzle', import.meta.url),
);

/** Applies the migrations that the database has not recorded yet. */
export async function runMigrations(databaseUrl: string): Promise<void> {
  const { pool, database } = createDatabase(databaseUrl);
  try {
    await migrate(database, { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}
