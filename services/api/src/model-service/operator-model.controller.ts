import { Controller, Get, Inject } from '@nestjs/common';
import { RISK_MODEL } from './model-service.tokens.js';
import type { FeatureName, RiskModel } from './risk-model.js';

export interface LoadedModelState {
  modelVersion: string;
  trainedAt: string;
  /** In the order of the model file. */
  features: FeatureName[];
}

/** The operator API of the model service: the model it loaded at start (ADR 0030). */
@Controller('operator')
export class OperatorModelController {
  constructor(@Inject(RISK_MODEL) private readonly riskModel: RiskModel) {}

  @Get('model')
  model(): LoadedModelState {
    return {
      modelVersion: this.riskModel.modelVersion,
      trainedAt: this.riskModel.trainedAt,
      features: this.riskModel.features.map((feature) => feature.name),
    };
  }
}
