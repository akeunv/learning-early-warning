import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkWeeklySummaryInput,
  checkWeeklySummaryOutput,
  providerOutputSchema,
  WEEKLY_SUMMARY_CONTRACT_VERSION,
  WEEKLY_SUMMARY_PROMPT,
  weeklySummaryInputOf,
} from './weekly-summary-contract.js';

// The example files belong to the contract: a change to a schema shows up here
// before any call to the provider.
const contractDirectory = join(
  import.meta.dirname,
  '../../../../contracts/weekly-summary',
);

function examples(
  side: 'input' | 'output',
  kind: 'valid' | 'invalid',
): [string, unknown][] {
  const directory = join(contractDirectory, 'examples', side, kind);
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .map((name) => [
      name,
      JSON.parse(readFileSync(join(directory, name), 'utf8')) as unknown,
    ]);
}

function contractFile(name: string): string {
  return readFileSync(join(contractDirectory, name), 'utf8');
}

describe('weekly summary contract files', () => {
  it('names the files of the version that the code uses', () => {
    expect(WEEKLY_SUMMARY_CONTRACT_VERSION).toBe('v1');
    expect(WEEKLY_SUMMARY_PROMPT).toBe(contractFile('v1.prompt.md'));
  });

  it.each([
    ['input', 'valid'],
    ['input', 'invalid'],
    ['output', 'valid'],
    ['output', 'invalid'],
  ] as const)('has %s examples that are %s', (side, kind) => {
    expect(examples(side, kind).length).toBeGreaterThan(0);
  });
});

describe('checkWeeklySummaryInput', () => {
  it.each(examples('input', 'valid'))('accepts %s', (_name, value) => {
    expect(checkWeeklySummaryInput(value)).toEqual({ valid: true, value });
  });

  it.each(examples('input', 'invalid'))('rejects %s', (_name, value) => {
    const result = checkWeeklySummaryInput(value);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });
});

describe('checkWeeklySummaryOutput', () => {
  it.each(examples('output', 'valid'))('accepts %s', (_name, value) => {
    expect(checkWeeklySummaryOutput(value)).toEqual({ valid: true, value });
  });

  it.each(examples('output', 'invalid'))('rejects %s', (_name, value) => {
    expect(checkWeeklySummaryOutput(value).valid).toBe(false);
  });

  // Each value sits in a row of its own: it.each spreads a bare array into arguments.
  it.each([[null], ['summary'], [42], [[]]])(
    'rejects %j, which is not an object',
    (value) => {
      expect(checkWeeklySummaryOutput(value).valid).toBe(false);
    },
  );
});

describe('providerOutputSchema', () => {
  const full = JSON.parse(contractFile('v1.output.schema.json')) as {
    properties: { summary: Record<string, unknown> };
  } & Record<string, unknown>;

  it('is the output schema without string lengths and identifiers', () => {
    const { minLength, maxLength, ...summary } = full.properties.summary;
    const { $schema, $id, ...rest } = full;
    expect([minLength, maxLength, $schema, $id]).not.toContain(undefined);

    expect(providerOutputSchema()).toEqual({
      ...rest,
      properties: { summary },
    });
  });

  it('leaves the contract file unchanged', () => {
    providerOutputSchema();
    expect(
      (JSON.parse(contractFile('v1.output.schema.json')) as typeof full)
        .properties.summary.maxLength,
    ).toBe(400);
  });
});

describe('weeklySummaryInputOf', () => {
  const prediction = {
    features: {
      days_since_start: 21,
      click_count_total: 12,
      active_day_count: 2,
      click_count_last_7_days: 0,
      days_since_last_activity: 16,
    },
    riskScore: 0.87,
    riskReasons: [
      { feature: 'click_count_last_7_days' as const, value: 0 },
      { feature: 'days_since_last_activity' as const, value: 16 },
    ],
  };

  it('builds an input that passes the input schema', () => {
    const input = weeklySummaryInputOf(prediction);
    expect(input).toEqual(prediction);
    expect(checkWeeklySummaryInput(input).valid).toBe(true);
  });

  it('carries no field of a stored row besides the contract fields', () => {
    const row = {
      ...prediction,
      id: '60000000-0000-4000-8000-000000000001',
      learnerId: '30000000-0000-4000-8000-000000000001',
      enrollmentId: '70000000-0000-4000-8000-000000000001',
      courseRunId: '20000000-0000-4000-8000-000000000001',
    };
    expect(Object.keys(weeklySummaryInputOf(row)).sort()).toEqual([
      'features',
      'riskReasons',
      'riskScore',
    ]);
  });
});
