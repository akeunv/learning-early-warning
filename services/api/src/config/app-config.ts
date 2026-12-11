import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
}

/** Settings of the worker process, which does not listen on a port. */
export interface WorkerConfig {
  databaseUrl: string;
  redisUrl: string;
  mongodbUrl: string;
}

/** Settings of the model service (ADR 0021, ADR 0024). */
export interface ModelServiceConfig {
  port: number;
  databaseUrl: string;
  /** The object storage folder that holds models/risk/<version>/model.json. */
  objectStorageDir: string;
  /** The model version to load at start. */
  riskModelVersion: string;
}

type Environment = Record<string, string | undefined>;

const DEFAULT_PORT = 3000;
const DEFAULT_MODEL_SERVICE_PORT = 3001;
// The model version pattern of contracts/risk-model/v1.schema.json. It also
// keeps the version a single folder name inside the object storage folder.
const MODEL_VERSION_PATTERN = /^[a-z0-9]([a-z0-9.-]{0,61}[a-z0-9])?$/;
const PORT_PATTERN = /^[0-9]+$/;
const MAX_PORT = 65535;

/**
 * Validates the settings. An empty value counts as not set. Messages never
 * repeat a value, because DATABASE_URL carries a password.
 */
export function parseAppConfig(environment: Environment): AppConfig {
  return {
    port: parsePort(environment.PORT),
    databaseUrl: parseDatabaseUrl(environment.DATABASE_URL),
    redisUrl: parseRedisUrl(environment.REDIS_URL),
  };
}

export function parseWorkerConfig(environment: Environment): WorkerConfig {
  return {
    databaseUrl: parseDatabaseUrl(environment.DATABASE_URL),
    redisUrl: parseRedisUrl(environment.REDIS_URL),
    mongodbUrl: parseMongodbUrl(environment.MONGODB_URL),
  };
}

export function parseModelServiceConfig(
  environment: Environment,
): ModelServiceConfig {
  return {
    port: parsePort(environment.PORT, DEFAULT_MODEL_SERVICE_PORT),
    databaseUrl: parseDatabaseUrl(environment.DATABASE_URL),
    objectStorageDir: requireValue(
      'OBJECT_STORAGE_DIR',
      environment.OBJECT_STORAGE_DIR,
    ),
    riskModelVersion: parseModelVersion(environment.RISK_MODEL_VERSION),
  };
}

export function loadModelServiceConfig(
  environment: Environment = process.env,
  envFilePath = '.env',
): ModelServiceConfig {
  return parseModelServiceConfig(mergeEnvironment(environment, envFilePath));
}

export function loadWorkerConfig(
  environment: Environment = process.env,
  envFilePath = '.env',
): WorkerConfig {
  return parseWorkerConfig(mergeEnvironment(environment, envFilePath));
}

/**
 * Reads the settings with this precedence: defaults < env file < environment
 * variables. A missing env file is not an error; containers use variables only.
 */
export function loadAppConfig(
  environment: Environment = process.env,
  envFilePath = '.env',
): AppConfig {
  return parseAppConfig(mergeEnvironment(environment, envFilePath));
}

/**
 * Reads DATABASE_URL with the same precedence as loadAppConfig, for the
 * command-line tools, which do not listen on a port.
 */
export function loadDatabaseUrl(
  environment: Environment = process.env,
  envFilePath = '.env',
): string {
  return parseDatabaseUrl(
    mergeEnvironment(environment, envFilePath).DATABASE_URL,
  );
}

function mergeEnvironment(
  environment: Environment,
  envFilePath: string,
): Environment {
  const fromFile = existsSync(envFilePath)
    ? parseEnv(readFileSync(envFilePath, 'utf8'))
    : {};
  const setVariables = Object.fromEntries(
    Object.entries(environment).filter(([, value]) => value !== ''),
  );
  return { ...fromFile, ...setVariables };
}

function parsePort(
  value: string | undefined,
  defaultPort = DEFAULT_PORT,
): number {
  if (value === undefined || value === '') {
    return defaultPort;
  }
  const port = PORT_PATTERN.test(value) ? Number(value) : Number.NaN;
  if (!(port >= 1 && port <= MAX_PORT)) {
    throw new Error('PORT must be an integer from 1 to 65535.');
  }
  return port;
}

function parseModelVersion(value: string | undefined): string {
  const required = requireValue('RISK_MODEL_VERSION', value);
  if (!MODEL_VERSION_PATTERN.test(required)) {
    throw new Error(
      'RISK_MODEL_VERSION must be a model version name: lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit.',
    );
  }
  return required;
}

function parseDatabaseUrl(value: string | undefined): string {
  return parseUrl('DATABASE_URL', value, ['postgres:', 'postgresql:']);
}

function parseRedisUrl(value: string | undefined): string {
  return parseUrl('REDIS_URL', value, ['redis:', 'rediss:']);
}

function parseMongodbUrl(value: string | undefined): string {
  const required = requireValue('MONGODB_URL', value);
  // A replica set URL lists several hosts, which the URL class cannot parse,
  // so only the scheme is checked here and the driver checks the rest.
  if (!/^mongodb(\+srv)?:\/\//.test(required)) {
    throw new Error('MONGODB_URL must be a mongodb:// or mongodb+srv:// URL.');
  }
  return required;
}

function parseUrl(
  name: string,
  value: string | undefined,
  protocols: string[],
): string {
  const required = requireValue(name, value);
  let protocol: string;
  try {
    protocol = new URL(required).protocol;
  } catch {
    protocol = '';
  }
  if (!protocols.includes(protocol)) {
    const schemes = protocols.map((scheme) => `${scheme}//`).join(' or ');
    throw new Error(`${name} must be a ${schemes} URL.`);
  }
  return required;
}

function requireValue(name: string, value: string | undefined): string {
  if (value === undefined || value === '') {
    throw new Error(`${name} is required.`);
  }
  return value;
}
