import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadAppConfig,
  loadDatabaseUrl,
  parseAppConfig,
} from './app-config.js';

const DATABASE_URL = 'postgres://app:not-a-secret@localhost:5432/app';

describe('parseAppConfig', () => {
  it('reads PORT and DATABASE_URL', () => {
    expect(parseAppConfig({ PORT: '8080', DATABASE_URL })).toEqual({
      port: 8080,
      databaseUrl: DATABASE_URL,
    });
  });

  it.each([
    ['not set', undefined],
    ['empty', ''],
  ])('uses port 3000 when PORT is %s', (_case, port) => {
    expect(parseAppConfig({ PORT: port, DATABASE_URL }).port).toBe(3000);
  });

  it.each(['abc', '3000abc', '-1', '0', '65536', '1.5', ' 3000'])(
    'rejects PORT=%j',
    (port) => {
      expect(() => parseAppConfig({ PORT: port, DATABASE_URL })).toThrow(
        /PORT must be an integer from 1 to 65535/,
      );
    },
  );

  it.each([
    ['not set', undefined],
    ['empty', ''],
  ])('rejects DATABASE_URL that is %s', (_case, databaseUrl) => {
    expect(() => parseAppConfig({ DATABASE_URL: databaseUrl })).toThrow(
      /DATABASE_URL is required/,
    );
  });

  it('rejects a DATABASE_URL that is not a PostgreSQL URL without echoing it', () => {
    const value = 'mysql://user:hunter2@localhost/app';
    expect(() => parseAppConfig({ DATABASE_URL: value })).toThrow(
      /DATABASE_URL must be a postgres:\/\/ or postgresql:\/\/ URL/,
    );
    expect(() => parseAppConfig({ DATABASE_URL: value })).not.toThrow(
      /hunter2/,
    );
  });
});

describe('loadAppConfig', () => {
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
    writeFileSync(envFilePath, `PORT=4000\nDATABASE_URL=${DATABASE_URL}\n`);
    expect(loadAppConfig({}, envFilePath)).toEqual({
      port: 4000,
      databaseUrl: DATABASE_URL,
    });
  });

  it('lets environment variables override the env file', () => {
    writeFileSync(envFilePath, `PORT=4000\nDATABASE_URL=${DATABASE_URL}\n`);
    expect(loadAppConfig({ PORT: '5000' }, envFilePath).port).toBe(5000);
  });

  it('treats an empty environment variable as not set', () => {
    writeFileSync(envFilePath, `PORT=4000\nDATABASE_URL=${DATABASE_URL}\n`);
    expect(loadAppConfig({ PORT: '' }, envFilePath).port).toBe(4000);
  });

  it('reads DATABASE_URL for the command-line tools without checking PORT', () => {
    writeFileSync(envFilePath, `DATABASE_URL=${DATABASE_URL}\n`);
    expect(loadDatabaseUrl({ PORT: 'abc' }, envFilePath)).toBe(DATABASE_URL);
  });

  it('works without an env file', () => {
    expect(loadAppConfig({ DATABASE_URL }, envFilePath)).toEqual({
      port: 3000,
      databaseUrl: DATABASE_URL,
    });
  });
});
