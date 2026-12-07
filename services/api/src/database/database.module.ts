import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

export interface DatabaseConnection {
  pool: pg.Pool;
  database: Database;
}

export const DATABASE = Symbol('DATABASE');
const CONNECTION = Symbol('CONNECTION');

/** A new connection fails after this time instead of waiting for the TCP timeout. */
const CONNECTION_TIMEOUT_MS = 3000;

const logger = new Logger('Database');

/**
 * Opens a connection pool; the caller ends the pool when done. An idle
 * connection that the server closes (a restart, for example) is logged and
 * replaced on the next query, instead of ending the process.
 */
export function createDatabase(databaseUrl: string): DatabaseConnection {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
  });
  pool.on('error', (error) => {
    logger.warn(`An idle database connection failed: ${error.message}`);
  });
  return { pool, database: drizzle({ client: pool, schema }) };
}

@Global()
@Module({
  providers: [
    {
      provide: CONNECTION,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => createDatabase(config.databaseUrl),
    },
    {
      provide: DATABASE,
      inject: [CONNECTION],
      useFactory: (connection: DatabaseConnection) => connection.database,
    },
  ],
  exports: [DATABASE],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(
    @Inject(CONNECTION) private readonly connection: DatabaseConnection,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.connection.pool.end();
  }
}
