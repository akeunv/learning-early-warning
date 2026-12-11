import { defineConfig } from 'vitest/config';

// Three projects share one run so that line coverage counts every test kind
// together: `vitest run --project unit` (or integration, e2e) runs one of them.
// Integration and e2e tests start one PostgreSQL, Redis and MongoDB container
// per project through Testcontainers, so they need Docker.
const databaseProject = {
  globalSetup: [
    'test/support/postgres-global-setup.ts',
    'test/support/queue-global-setup.ts',
  ],
  testTimeout: 30_000,
  hookTimeout: 120_000,
};

export default defineConfig({
  test: {
    globals: true,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['src/**/*.spec.ts'] },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/**/*.integration-spec.ts'],
          ...databaseProject,
        },
      },
      {
        extends: true,
        test: {
          name: 'e2e',
          include: ['test/**/*.e2e-spec.ts'],
          ...databaseProject,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // main.ts, worker.ts, model-service.ts and the command-line entry points only
      // read the environment and call functions that the tests cover.
      exclude: [
        'src/**/*.spec.ts',
        'src/main.ts',
        'src/worker.ts',
        'src/model-service.ts',
        'src/cli/**',
      ],
      thresholds: { lines: 80 },
    },
  },
});
