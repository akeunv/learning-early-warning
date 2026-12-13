import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import type { FeatureValues, RiskReason } from '../model-service/risk-model.js';

/** The version of contracts/weekly-summary/ that this code sends and checks (ADR 0033). */
export const WEEKLY_SUMMARY_CONTRACT_VERSION = 'v1';

/** What the summary job sends for one risk prediction: aggregate values only. */
export interface WeeklySummaryInput {
  features: FeatureValues;
  riskScore: number;
  riskReasons: RiskReason[];
}

/** A response that passed contracts/weekly-summary/v1.output.schema.json. */
export interface WeeklySummaryOutput {
  summary: string;
}

export type ContractCheck<T> =
  { valid: true; value: T } | { valid: false; errors: string[] };

// The contract files themselves, read from the repository root (src/ or dist/
// in development, /app in the image), not copies of them.
const CONTRACT_DIR = join(
  import.meta.dirname,
  '../../../../contracts/weekly-summary',
);

function contractFile(name: string): string {
  return readFileSync(
    join(CONTRACT_DIR, `${WEEKLY_SUMMARY_CONTRACT_VERSION}.${name}`),
    'utf8',
  );
}

/** The system prompt, contracts/weekly-summary/v1.prompt.md. */
export const WEEKLY_SUMMARY_PROMPT = contractFile('prompt.md');

const outputSchema = JSON.parse(contractFile('output.schema.json')) as Record<
  string,
  unknown
>;

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateInput = ajv.compile<WeeklySummaryInput>(
  JSON.parse(contractFile('input.schema.json')) as object,
);
const validateOutput = ajv.compile<WeeklySummaryOutput>(outputSchema);

/** Checks a value against contracts/weekly-summary/v1.input.schema.json. */
export function checkWeeklySummaryInput(
  value: unknown,
): ContractCheck<WeeklySummaryInput> {
  if (validateInput(value)) {
    return { valid: true, value };
  }
  return { valid: false, errors: (validateInput.errors ?? []).map(describe) };
}

/** Checks a value against contracts/weekly-summary/v1.output.schema.json, lengths included. */
export function checkWeeklySummaryOutput(
  value: unknown,
): ContractCheck<WeeklySummaryOutput> {
  if (validateOutput(value)) {
    return { valid: true, value };
  }
  return { valid: false, errors: (validateOutput.errors ?? []).map(describe) };
}

function describe(error: ErrorObject): string {
  const params = error.params as {
    missingProperty?: string;
    additionalProperty?: string;
  };
  const property = params.missingProperty ?? params.additionalProperty;
  const path =
    error.instancePath + (property === undefined ? '' : `/${property}`);
  return `${path || '/'} ${error.message ?? 'is not valid'}`;
}

/** Keywords that structured output rejects; the Ajv check still applies them. */
const PROVIDER_REJECTED_KEYWORDS = new Set([
  '$schema',
  '$id',
  'minLength',
  'maxLength',
]);

/**
 * The output schema as the provider accepts it: without the string lengths
 * and the schema identifiers, which structured output rejects.
 */
export function providerOutputSchema(): Record<string, unknown> {
  return withoutRejectedKeywords(outputSchema) as Record<string, unknown>;
}

function withoutRejectedKeywords(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutRejectedKeywords);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !PROVIDER_REJECTED_KEYWORDS.has(key))
      .map(([key, child]) => [key, withoutRejectedKeywords(child)]),
  );
}

/**
 * The input for one stored risk prediction. Only the contract fields are
 * copied, so identifiers on the row never reach the provider.
 */
export function weeklySummaryInputOf(prediction: {
  features: FeatureValues;
  riskScore: number;
  riskReasons: RiskReason[];
}): WeeklySummaryInput {
  const { features } = prediction;
  return {
    features: {
      days_since_start: features.days_since_start,
      click_count_total: features.click_count_total,
      active_day_count: features.active_day_count,
      click_count_last_7_days: features.click_count_last_7_days,
      days_since_last_activity: features.days_since_last_activity,
    },
    riskScore: prediction.riskScore,
    riskReasons: prediction.riskReasons.map((reason) => ({
      feature: reason.feature,
      value: reason.value,
    })),
  };
}
