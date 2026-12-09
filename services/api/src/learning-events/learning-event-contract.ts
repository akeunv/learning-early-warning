import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { FieldError } from '../common/problem-details.filter.js';
import type { LearningEvent } from './learning-event.js';

export type LearningEventCheck =
  | { valid: true; event: LearningEvent }
  | { valid: false; errors: FieldError[] };

// The schema file is the contract itself, read from the repository root
// (src/ or dist/ in development, /app in the image), not a copy of it.
const SCHEMA_PATH = join(
  import.meta.dirname,
  '../../../../contracts/learning-event/v1.schema.json',
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats.default(ajv, ['uuid', 'date-time']);
const validate = ajv.compile<LearningEvent>(
  JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as object,
);

/**
 * Checks a value against contracts/learning-event/v1.schema.json. Error
 * fields are property paths inside the event, such as `eventId`.
 */
export function checkLearningEvent(value: unknown): LearningEventCheck {
  if (validate(value)) {
    return { valid: true, event: value };
  }
  return { valid: false, errors: toFieldErrors(validate.errors ?? []) };
}

/** Groups the schema errors by the property they are about. */
function toFieldErrors(errors: ErrorObject[]): FieldError[] {
  const messages = new Map<string, string[]>();
  for (const error of errors) {
    const field = fieldOf(error);
    const message = error.message ?? 'is not valid';
    messages.set(field, [...(messages.get(field) ?? []), message]);
  }
  return [...messages].map(([field, fieldMessages]) => ({
    field,
    messages: fieldMessages,
  }));
}

/** The path of the property, with a missing or unknown property named itself. */
function fieldOf(error: ErrorObject): string {
  const path = error.instancePath.split('/').slice(1);
  const params = error.params as {
    missingProperty?: string;
    additionalProperty?: string;
  };
  const property = params.missingProperty ?? params.additionalProperty;
  if (property !== undefined) {
    path.push(property);
  }
  return path.join('.');
}
