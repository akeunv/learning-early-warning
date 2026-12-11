import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

/** The model's features in the order of the contract (ADR 0019). */
export const FEATURE_NAMES = [
  'days_since_start',
  'click_count_total',
  'active_day_count',
  'click_count_last_7_days',
  'days_since_last_activity',
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];
export type FeatureValues = Record<FeatureName, number>;

export interface RiskModelFeature {
  name: FeatureName;
  transform: 'log1p' | 'none';
  mean: number;
  scale: number;
  coefficient: number;
}

/** A model file as contracts/risk-model/v1.schema.json describes it (ADR 0020). */
export interface RiskModel {
  schemaVersion: 1;
  modelVersion: string;
  trainedAt: string;
  trainingData: {
    rawSha256: string;
    courseRuns: { codeModule: string; codePresentation: string }[];
  };
  features: RiskModelFeature[];
  intercept: number;
  trainer: { name: string; version: string };
}

export type RiskModelCheck =
  { valid: true; model: RiskModel } | { valid: false; errors: string[] };

/** A feature that raised a learner's risk score, with the learner's value (ADR 0023). */
export interface RiskReason {
  feature: FeatureName;
  value: number;
}

const MAX_RISK_REASONS = 2;

// The schema file is the contract itself, read from the repository root
// (src/ or dist/ in development, /app in the image), not a copy of it.
const SCHEMA_NAME = 'contracts/risk-model/v1.schema.json';
const SCHEMA_PATH = join(import.meta.dirname, '../../../..', SCHEMA_NAME);

// strictTypes stays off: each prefixItems entry of the contract narrows `name`
// next to a $ref that already sets "type": "object", which strictTypes rejects.
const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false });
addFormats.default(ajv, ['date-time']);
const validate = ajv.compile<RiskModel>(
  JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as object,
);

/** Checks a value against contracts/risk-model/v1.schema.json. */
export function checkRiskModel(value: unknown): RiskModelCheck {
  if (validate(value)) {
    return { valid: true, model: value };
  }
  return { valid: false, errors: (validate.errors ?? []).map(describe) };
}

function describe(error: ErrorObject): string {
  const params = error.params as { missingProperty?: string };
  const path =
    error.instancePath +
    (params.missingProperty === undefined ? '' : `/${params.missingProperty}`);
  return `${path || '/'} ${error.message ?? 'is not valid'}`;
}

/**
 * Reads models/risk/<modelVersion>/model.json from the object storage folder
 * and checks it (ADR 0024). Throws when the file is missing, is not JSON,
 * breaks the contract or names another model version.
 */
export function loadRiskModel(
  objectStorageDir: string,
  modelVersion: string,
): RiskModel {
  const modelPath = `models/risk/${modelVersion}/model.json`;
  let text: string;
  try {
    text = readFileSync(join(objectStorageDir, modelPath), 'utf8');
  } catch (error) {
    throw new Error(
      `The model file ${modelPath} cannot be read: ${messageOf(error)}`,
      { cause: error },
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `The model file ${modelPath} is not JSON: ${messageOf(error)}`,
      { cause: error },
    );
  }
  const check = checkRiskModel(value);
  if (!check.valid) {
    throw new Error(
      `The model file ${modelPath} does not match ${SCHEMA_NAME}: ${check.errors.join('; ')}`,
    );
  }
  if (check.model.modelVersion !== modelVersion) {
    throw new Error(
      `The model file ${modelPath} holds model version ${check.model.modelVersion}, not ${modelVersion}.`,
    );
  }
  return check.model;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The term that each feature adds to z: coefficient × (transformed value −
 * mean) / scale (ADR 0020, steps 1 to 3; ADR 0023 calls it the contribution).
 */
function contributions(
  model: RiskModel,
  features: FeatureValues,
): Map<FeatureName, number> {
  return new Map(
    model.features.map((feature) => {
      const value = features[feature.name];
      const transformed =
        feature.transform === 'log1p' ? Math.log1p(value) : value;
      return [
        feature.name,
        (feature.coefficient * (transformed - feature.mean)) / feature.scale,
      ];
    }),
  );
}

/** The risk score from 0 to 1 (ADR 0020, steps 4 and 5). */
export function riskScore(model: RiskModel, features: FeatureValues): number {
  let z = 0;
  for (const contribution of contributions(model, features).values()) {
    z += contribution;
  }
  z += model.intercept;
  // Written in two forms so that exp never overflows for a large |z|.
  if (z >= 0) {
    return 1 / (1 + Math.exp(-z));
  }
  const expZ = Math.exp(z);
  return expZ / (1 + expZ);
}

/**
 * Up to two features with a positive contribution, largest first.
 * days_since_start describes the course run, not the learner's activity, so it
 * is never a reason (ADR 0023).
 */
export function riskReasons(
  model: RiskModel,
  features: FeatureValues,
): RiskReason[] {
  return [...contributions(model, features)]
    .filter(
      ([name, contribution]) => name !== 'days_since_start' && contribution > 0,
    )
    .sort(([, left], [, right]) => right - left)
    .slice(0, MAX_RISK_REASONS)
    .map(([feature]) => ({ feature, value: features[feature] }));
}
