import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

// Keep in step with the postgres service in docker-compose.yml.
const POSTGRES_IMAGE = 'postgres:18.7-trixie';

let container: StartedPostgreSqlContainer | undefined;

/** Starts one PostgreSQL server for a test project; each test file makes its own database. */
export async function setup(project: TestProject): Promise<void> {
  container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  project.provide('postgresAdminUrl', container.getConnectionUri());
}

export async function teardown(): Promise<void> {
  await container?.stop();
}

declare module 'vitest' {
  export interface ProvidedContext {
    postgresAdminUrl: string;
  }
}
