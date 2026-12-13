import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadAppConfig,
  loadDatabaseUrl,
  loadModelServiceConfig,
  loadWorkerConfig,
  parseAppConfig,
  parseModelServiceConfig,
  parseWorkerConfig,
} from './app-config.js';

const DATABASE_URL = 'postgres://app:not-a-secret@localhost:5432/app';
const REDIS_URL = 'redis://:not-a-secret@localhost:6379';
const MONGODB_URL =
  'mongodb://app:not-a-secret@localhost:27017/?authSource=admin';

describe('parseAppConfig', () => {
  it('reads PORT and DATABASE_URL', () => {
    expect(parseAppConfig({ PORT: '8080', DATABASE_URL, REDIS_URL })).toEqual({
      port: 8080,
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
    });
  });

  it.each([
    ['not set', undefined],
    ['empty', ''],
  ])('uses port 3000 when PORT is %s', (_case, port) => {
    expect(parseAppConfig({ PORT: port, DATABASE_URL, REDIS_URL }).port).toBe(
      3000,
    );
  });

  it.each(['abc', '3000abc', '-1', '0', '65536', '1.5', ' 3000'])(
    'rejects PORT=%j',
    (port) => {
      expect(() =>
        parseAppConfig({ PORT: port, DATABASE_URL, REDIS_URL }),
      ).toThrow(/PORT must be an integer from 1 to 65535/);
    },
  );

  it.each([
    ['not set', undefined],
    ['empty', ''],
  ])('rejects DATABASE_URL that is %s', (_case, databaseUrl) => {
    expect(() =>
      parseAppConfig({ DATABASE_URL: databaseUrl, REDIS_URL }),
    ).toThrow(/DATABASE_URL is required/);
  });

  it('rejects a DATABASE_URL that is not a PostgreSQL URL without echoing it', () => {
    const value = 'mysql://user:hunter2@localhost/app';
    expect(() => parseAppConfig({ DATABASE_URL: value, REDIS_URL })).toThrow(
      /DATABASE_URL must be a postgres:\/\/ or postgresql:\/\/ URL/,
    );
    expect(() =>
      parseAppConfig({ DATABASE_URL: value, REDIS_URL }),
    ).not.toThrow(/hunter2/);
  });

  it.each([
    ['not set', undefined],
    ['empty', ''],
  ])('rejects REDIS_URL that is %s', (_case, redisUrl) => {
    expect(() => parseAppConfig({ DATABASE_URL, REDIS_URL: redisUrl })).toThrow(
      /REDIS_URL is required/,
    );
  });

  it.each([
    'redis://localhost:6379',
    'rediss://user:pass@cache.example:6380/2',
  ])('accepts REDIS_URL=%s', (redisUrl) => {
    expect(parseAppConfig({ DATABASE_URL, REDIS_URL: redisUrl }).redisUrl).toBe(
      redisUrl,
    );
  });

  it('rejects a REDIS_URL that is not a Redis URL without echoing it', () => {
    const value = 'http://user:hunter2@localhost:6379';
    expect(() => parseAppConfig({ DATABASE_URL, REDIS_URL: value })).toThrow(
      /REDIS_URL must be a redis:\/\/ or rediss:\/\/ URL/,
    );
    expect(() =>
      parseAppConfig({ DATABASE_URL, REDIS_URL: value }),
    ).not.toThrow(/hunter2/);
  });
});

describe('parseWorkerConfig', () => {
  it('reads DATABASE_URL, REDIS_URL and MONGODB_URL and ignores PORT', () => {
    expect(
      parseWorkerConfig({ PORT: 'abc', DATABASE_URL, REDIS_URL, MONGODB_URL }),
    ).toEqual({
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
      mongodbUrl: MONGODB_URL,
      weeklySummary: null,
    });
  });

  it('accepts a mongodb+srv:// URL', () => {
    const mongodbUrl = 'mongodb+srv://app:pass@cluster.example/';
    expect(
      parseWorkerConfig({ DATABASE_URL, REDIS_URL, MONGODB_URL: mongodbUrl })
        .mongodbUrl,
    ).toBe(mongodbUrl);
  });

  it.each([
    ['not set', undefined, /MONGODB_URL is required/],
    ['empty', '', /MONGODB_URL is required/],
    [
      'not a MongoDB URL',
      'postgres://app:hunter2@localhost/app',
      /MONGODB_URL must be a mongodb:\/\/ or mongodb\+srv:\/\/ URL/,
    ],
  ])('rejects MONGODB_URL that is %s', (_case, mongodbUrl, message) => {
    const environment = { DATABASE_URL, REDIS_URL, MONGODB_URL: mongodbUrl };
    expect(() => parseWorkerConfig(environment)).toThrow(message);
    expect(() => parseWorkerConfig(environment)).not.toThrow(/hunter2/);
  });

  it('rejects a missing REDIS_URL', () => {
    expect(() => parseWorkerConfig({ DATABASE_URL, MONGODB_URL })).toThrow(
      /REDIS_URL is required/,
    );
  });

  describe('weekly summary settings', () => {
    const base = { DATABASE_URL, REDIS_URL, MONGODB_URL };
    const ANTHROPIC_API_KEY = 'sk-ant-not-a-secret';

    it.each([
      ['not set', undefined],
      ['empty', ''],
    ])('turns the summaries off when ANTHROPIC_API_KEY is %s', (_case, key) => {
      expect(
        parseWorkerConfig({
          ...base,
          ANTHROPIC_API_KEY: key,
          WEEKLY_SUMMARY_MAX_LEARNERS: 'abc',
        }).weeklySummary,
      ).toBeNull();
    });

    it('uses the default model and number of learners with a key', () => {
      expect(
        parseWorkerConfig({ ...base, ANTHROPIC_API_KEY }).weeklySummary,
      ).toEqual({
        apiKey: ANTHROPIC_API_KEY,
        model: 'claude-haiku-5-5',
        maxLearners: 50,
      });
    });

    it('reads WEEKLY_SUMMARY_MODEL and WEEKLY_SUMMARY_MAX_LEARNERS', () => {
      expect(
        parseWorkerConfig({
          ...base,
          ANTHROPIC_API_KEY,
          WEEKLY_SUMMARY_MODEL: 'claude-sonnet-5-5',
          WEEKLY_SUMMARY_MAX_LEARNERS: '200',
        }).weeklySummary,
      ).toEqual({
        apiKey: ANTHROPIC_API_KEY,
        model: 'claude-sonnet-5-5',
        maxLearners: 200,
      });
    });

    it.each(['0', '201', '1.5', 'abc', '-1', ' 50'])(
      'rejects WEEKLY_SUMMARY_MAX_LEARNERS=%j without echoing the key',
      (value) => {
        const environment = {
          ...base,
          ANTHROPIC_API_KEY,
          WEEKLY_SUMMARY_MAX_LEARNERS: value,
        };
        expect(() => parseWorkerConfig(environment)).toThrow(
          'WEEKLY_SUMMARY_MAX_LEARNERS must be an integer from 1 to 200.',
        );
        expect(() => parseWorkerConfig(environment)).not.toThrow(
          /sk-ant-not-a-secret/,
        );
      },
    );
  });
});

describe('parseModelServiceConfig', () => {
  const OBJECT_STORAGE_DIR = '/data';
  const RISK_MODEL_VERSION = '2026-12-10.1';

  it('reads the five settings', () => {
    expect(
      parseModelServiceConfig({
        PORT: '4001',
        DATABASE_URL,
        REDIS_URL,
        OBJECT_STORAGE_DIR,
        RISK_MODEL_VERSION,
      }),
    ).toEqual({
      port: 4001,
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
      objectStorageDir: OBJECT_STORAGE_DIR,
      riskModelVersion: RISK_MODEL_VERSION,
    });
  });

  it('uses port 3001 when PORT is not set', () => {
    expect(
      parseModelServiceConfig({
        DATABASE_URL,
        REDIS_URL,
        OBJECT_STORAGE_DIR,
        RISK_MODEL_VERSION,
      }).port,
    ).toBe(3001);
  });

  it.each([
    'OBJECT_STORAGE_DIR',
    'RISK_MODEL_VERSION',
    'DATABASE_URL',
    'REDIS_URL',
  ])('rejects a missing %s', (name) => {
    const environment: Record<string, string> = {
      DATABASE_URL,
      REDIS_URL,
      OBJECT_STORAGE_DIR,
      RISK_MODEL_VERSION,
    };
    environment[name] = '';
    expect(() => parseModelServiceConfig(environment)).toThrow(
      `${name} is required.`,
    );
  });

  it.each(['2026-12-10.', 'Upper', '../2026-12-10.1', 'a/b', '-start'])(
    'rejects RISK_MODEL_VERSION=%j, which is not a model version name',
    (version) => {
      expect(() =>
        parseModelServiceConfig({
          DATABASE_URL,
          REDIS_URL,
          OBJECT_STORAGE_DIR,
          RISK_MODEL_VERSION: version,
        }),
      ).toThrow(/RISK_MODEL_VERSION must be a model version name/);
    },
  );
});

describe('loadAppConfig', () => {
  const ENV_FILE = `PORT=4000\nDATABASE_URL=${DATABASE_URL}\nREDIS_URL=${REDIS_URL}\n`;
  let directory: string;
  let envFilePath: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'app-config-'));
    envFilePath = join(directory, '.env');
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('reads values from the env file', () => {
    writeFileSync(envFilePath, ENV_FILE);
    expect(loadAppConfig({}, envFilePath)).toEqual({
      port: 4000,
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
    });
  });

  it('lets environment variables override the env file', () => {
    writeFileSync(envFilePath, ENV_FILE);
    expect(loadAppConfig({ PORT: '5000' }, envFilePath).port).toBe(5000);
  });

  it('treats an empty environment variable as not set', () => {
    writeFileSync(envFilePath, ENV_FILE);
    expect(loadAppConfig({ PORT: '' }, envFilePath).port).toBe(4000);
  });

  it('reads DATABASE_URL for the command-line tools without checking PORT', () => {
    writeFileSync(envFilePath, `DATABASE_URL=${DATABASE_URL}\n`);
    expect(loadDatabaseUrl({ PORT: 'abc' }, envFilePath)).toBe(DATABASE_URL);
  });

  it('works without an env file', () => {
    expect(loadAppConfig({ DATABASE_URL, REDIS_URL }, envFilePath)).toEqual({
      port: 3000,
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
    });
  });

  it('reads the model service settings from the env file and the environment', () => {
    writeFileSync(
      envFilePath,
      `DATABASE_URL=${DATABASE_URL}
REDIS_URL=${REDIS_URL}
OBJECT_STORAGE_DIR=/data
`,
    );
    expect(
      loadModelServiceConfig({ RISK_MODEL_VERSION: 'v1' }, envFilePath),
    ).toEqual({
      port: 3001,
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
      objectStorageDir: '/data',
      riskModelVersion: 'v1',
    });
  });

  it('reads the worker settings from the env file and the environment', () => {
    writeFileSync(
      envFilePath,
      `DATABASE_URL=${DATABASE_URL}
REDIS_URL=${REDIS_URL}
`,
    );
    expect(loadWorkerConfig({ MONGODB_URL }, envFilePath)).toEqual({
      databaseUrl: DATABASE_URL,
      redisUrl: REDIS_URL,
      mongodbUrl: MONGODB_URL,
      weeklySummary: null,
    });
  });
});
