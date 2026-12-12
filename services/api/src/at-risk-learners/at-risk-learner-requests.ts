import { IsInt, IsNumber, Max, Min } from 'class-validator';
import { toDecimal } from '../common/decimal-query.js';

/** Query parameters of the at-risk learner list (ADR 0026). */
export class AtRiskLearnerQuery {
  /** The risk threshold: the lowest risk score on the list. */
  @toDecimal()
  @IsNumber()
  @Min(0)
  @Max(1)
  minRiskScore = 0.5;

  /** The most learners in one response. */
  @toDecimal()
  @IsInt()
  @Min(1)
  @Max(200)
  limit = 50;
}
