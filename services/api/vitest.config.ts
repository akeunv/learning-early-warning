import { defineConfig } from 'vitest/config';

// Two projects share one run so that line coverage counts unit and e2e tests
// together: `vitest run --project unit` or `--project e2e` runs one of them.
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
        test: { name: 'e2e', include: ['test/**/*.e2e-spec.ts'] },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // main.ts only starts the server; the e2e tests build the same app module.
      exclude: ['src/**/*.spec.ts', 'src/main.ts'],
      thresholds: { lines: 80 },
    },
  },
});
