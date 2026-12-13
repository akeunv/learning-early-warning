import { IsInt, IsNumber, Max, Min } from 'class-validator';
import { toDecimal } from '../common/decimal-query.js';

/** The default risk threshold of the list, which the weekly summary job uses too (ADR 0032). */
export const DEFAULT_MIN_RISK_SCORE = 0.5;

/** Query parameters of the at-risk learner list (ADR 0026). */
export class AtRiskLearnerQuery {
  /** The risk threshold: the lowest risk score on the list. */
  @toDecimal()
  @IsNumber()
  @Min(0)
  @Max(1)
  minRiskScore = DEFAULT_MIN_RISK_SCORE;

  /** The most learners in one response. */
  @toDecimal()
  @IsInt()
  @Min(1)
  @Max(200)
  limit = 50;
}
