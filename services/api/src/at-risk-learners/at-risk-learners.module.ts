import { Module } from '@nestjs/common';
import { AtRiskLearnersController } from './at-risk-learners.controller.js';
import { AtRiskLearnersService } from './at-risk-learners.service.js';

@Module({
  controllers: [AtRiskLearnersController],
  providers: [AtRiskLearnersService],
})
export class AtRiskLearnersModule {}
