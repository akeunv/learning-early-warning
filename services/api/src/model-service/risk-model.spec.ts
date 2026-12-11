import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkRiskModel,
  type FeatureValues,
  loadRiskModel,
  type RiskModel,
  riskReasons,
  riskScore,
} from './risk-model.js';

// The example files belong to the contract: the training step runs the same
// examples, so a change to the schema or to the score computation shows up
// on both sides.
const examplesDirectory = join(
  import.meta.dirname,
  '../../../../contracts/risk-model/examples',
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

interface ScoringExamples {
  tolerance: number;
  model: RiskModel;
  cases: { name: string; features: FeatureValues; expectedRiskScore: number }[];
}

const scoring = JSON.parse(
  readFileSync(join(examplesDirectory, 'scoring.json'), 'utf8'),
) as ScoringExamples;

describe('checkRiskModel', () => {
  it('has examples of both kinds', () => {
    expect(examples('valid').length).toBeGreaterThan(0);
    expect(examples('invalid').length).toBeGreaterThan(0);
  });

  it.each(examples('valid'))('accepts %s', (_name, value) => {
    expect(checkRiskModel(value)).toEqual({ valid: true, model: value });
  });

  it.each(examples('invalid'))('rejects %s', (_name, value) => {
    const result = checkRiskModel(value);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  it('accepts the model of the scoring examples', () => {
    expect(checkRiskModel(scoring.model).valid).toBe(true);
  });
});

describe('riskScore', () => {
  it('has scoring cases', () => {
    expect(scoring.cases.length).toBeGreaterThan(0);
  });

  it.each(scoring.cases.map((example) => [example.name, example] as const))(
    'matches the expected score for %s',
    (_name, example) => {
      const score = riskScore(scoring.model, example.features);
      expect(Math.abs(score - example.expectedRiskScore)).toBeLessThanOrEqual(
        scoring.tolerance,
      );
    },
  );

  it('stays between 0 and 1 for extreme values', () => {
    const quiet: FeatureValues = {
      days_since_start: 70,
      click_count_total: 0,
      active_day_count: 0,
      click_count_last_7_days: 0,
      days_since_last_activity: 1e6,
    };
    const busy: FeatureValues = {
      days_since_start: 7,
      click_count_total: 1e12,
      active_day_count: 1e12,
      click_count_last_7_days: 1e12,
      days_since_last_activity: -1e6,
    };
    for (const features of [quiet, busy]) {
      const score = riskScore(scoring.model, features);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
  });
});

describe('riskReasons', () => {
  const noActivity: FeatureValues = {
    days_since_start: 7,
    click_count_total: 0,
    active_day_count: 0,
    click_count_last_7_days: 0,
    days_since_last_activity: 7,
  };

  it('lists the two features that raise the score most, largest first', () => {
    // Contributions with the example model: click_count_total 2.76,
    // active_day_count 1.07, click_count_last_7_days 0.95,
    // days_since_last_activity 0.05.
    expect(riskReasons(scoring.model, noActivity)).toEqual([
      { feature: 'click_count_total', value: 0 },
      { feature: 'active_day_count', value: 0 },
    ]);
  });

  it('leaves out days_since_start even when it raises the score', () => {
    const lateAndActive: FeatureValues = {
      days_since_start: 70,
      click_count_total: 1000,
      active_day_count: 30,
      click_count_last_7_days: 100,
      days_since_last_activity: 0,
    };
    expect(riskReasons(scoring.model, lateAndActive)).toEqual([]);
  });

  it('lists only features with a positive contribution', () => {
    const recentlyActive: FeatureValues = {
      ...noActivity,
      click_count_total: 1000,
      active_day_count: 30,
      days_since_last_activity: 0,
    };
    // Only click_count_last_7_days is below its training mean.
    expect(riskReasons(scoring.model, recentlyActive)).toEqual([
      { feature: 'click_count_last_7_days', value: 0 },
    ]);
  });
});

describe('loadRiskModel', () => {
  function objectStorage(files: Record<string, string>): string {
    const directory = mkdtempSync(join(tmpdir(), 'risk-model-'));
    for (const [path, content] of Object.entries(files)) {
      const fullPath = join(directory, path);
      mkdirSync(join(fullPath, '..'), { recursive: true });
      writeFileSync(fullPath, content);
    }
    return directory;
  }

  const version = scoring.model.modelVersion;
  const modelPath = `models/risk/${version}/model.json`;

  it('reads models/risk/<version>/model.json', () => {
    const directory = objectStorage({
      [modelPath]: JSON.stringify(scoring.model),
    });
    expect(loadRiskModel(directory, version)).toEqual(scoring.model);
  });

  it('fails when the file is missing', () => {
    expect(() => loadRiskModel(objectStorage({}), version)).toThrow(
      `The model file ${modelPath} cannot be read`,
    );
  });

  it('fails when the file is not JSON', () => {
    const directory = objectStorage({ [modelPath]: '{ not json' });
    expect(() => loadRiskModel(directory, version)).toThrow(
      `The model file ${modelPath} is not JSON`,
    );
  });

  it('fails when the file breaks the contract, naming the problem', () => {
    const withoutIntercept: Partial<RiskModel> = { ...scoring.model };
    delete withoutIntercept.intercept;
    const directory = objectStorage({
      [modelPath]: JSON.stringify(withoutIntercept),
    });
    expect(() => loadRiskModel(directory, version)).toThrow(
      /does not match contracts\/risk-model\/v1\.schema\.json: .*intercept/,
    );
  });

  it('fails when the file holds another model version', () => {
    const directory = objectStorage({
      [modelPath]: JSON.stringify({ ...scoring.model, modelVersion: 'other' }),
    });
    expect(() => loadRiskModel(directory, version)).toThrow(
      `The model file ${modelPath} holds model version other, not ${version}.`,
    );
  });
});
