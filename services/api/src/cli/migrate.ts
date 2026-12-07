// Applies the database migrations that are not applied yet.
//
// Purpose:    run before the API starts (docker compose runs it as a one-off service).
// Parameters: none. Reads DATABASE_URL from the environment or a .env file.
// Example:    npm run migrate --workspace services/api
import { ConsoleLogger } from '@nestjs/common';
import { loadDatabaseUrl } from '../config/app-config.js';
import { runMigrations } from '../database/migrations.js';

const logger = new ConsoleLogger('Migrate', { json: true });

try {
  await runMigrations(loadDatabaseUrl());
  logger.log('Migrations are up to date.');
} catch (error) {
  logger.error(
    'Migration failed.',
    error instanceof Error ? error.stack : String(error),
  );
  process.exitCode = 1;
}
