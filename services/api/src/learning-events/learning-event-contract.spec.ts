import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkLearningEvent } from './learning-event-contract.js';

// The example files belong to the contract: every consumer of the contract
// runs the same examples, so a change to the schema shows up here first.
const examplesDirectory = join(
  import.meta.dirname,
  '../../../../contracts/learning-event/examples',
);

function examples(kind: 'valid' | 'invalid'): [string, unknown][] {
  const directory = join(examplesDirectory, kind);
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .map((name) => [
      name,
      JSON.parse(readFileSync(join(directory, name), 'utf8')) as unknown,
    ]);
}

/** The property each invalid example gets wrong, by file name. */
const invalidField: Record<string, string> = {
  'missing-event-id.json': 'eventId',
  'event-id-not-uuid.json': 'eventId',
  'unknown-event-type.json': 'eventType',
  'occurred-at-without-offset.json': 'occurredAt',
  'unsupported-schema-version.json': 'schemaVersion',
  'extra-property.json': 'learnerName',
};

describe('checkLearningEvent', () => {
  it('has examples of both kinds', () => {
    expect(examples('valid').length).toBeGreaterThan(0);
    expect(
      examples('invalid')
        .map(([name]) => name)
        .sort(),
    ).toEqual(Object.keys(invalidField).sort());
  });

  it.each(examples('valid'))('accepts %s', (_name, value) => {
    expect(checkLearningEvent(value)).toEqual({ valid: true, event: value });
  });

  it.each(examples('invalid'))(
    'rejects %s and names the field',
    (name, value) => {
      const result = checkLearningEvent(value);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.errors.map((error) => error.field)).toContain(
          invalidField[name],
        );
      }
    },
  );

  // Each value sits in a row of its own: it.each spreads a bare array into arguments.
  it.each([[null], ['event'], [42], [[]]])(
    'rejects %j, which is not an object',
    (value) => {
      expect(checkLearningEvent(value).valid).toBe(false);
    },
  );
});
