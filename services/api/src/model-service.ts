// The model service: loads the risk model, then serves prediction runs, health
// probes and metrics (ADR 0021). It runs from the API image as a process of
// its own.
//
// Reads DATABASE_URL, REDIS_URL, OBJECT_STORAGE_DIR, RISK_MODEL_VERSION and PORT (default
// 3001) from the environment or a .env file.
// Example: node dist/model-service.js
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { configureApp } from './app-setup.js';
import { loadModelServiceConfig } from './config/app-config.js';
import { ModelServiceModule } from './model-service/model-service.module.js';
import { loadRiskModel } from './model-service/risk-model.js';

Logger.overrideLogger(new ConsoleLogger({ json: true }));
const logger = new Logger('ModelService');

try {
  const config = loadModelServiceConfig();
  // The model is checked before the service listens, so a missing or broken
  // model file stops the service instead of producing risk scores (ADR 0024).
  const model = loadRiskModel(config.objectStorageDir, config.riskModelVersion);
  logger.log(`Loaded risk model ${model.modelVersion}.`);

  const app = await NestFactory.create(
    ModelServiceModule.register({ config, model }),
    // Nest declares its option types as classes; an object literal is the documented use.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
    { logger: new ConsoleLogger({ json: true }) },
  );
  configureApp(app);
  app.enableShutdownHooks();
  await app.listen(config.port);
} catch (error) {
  logger.error(
    `The model service did not start: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
