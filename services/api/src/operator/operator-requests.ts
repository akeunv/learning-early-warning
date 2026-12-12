import { IsInt, Max, Min } from 'class-validator';
import { toDecimal } from '../common/decimal-query.js';

/** Query parameters of the prediction run list of the operator API (ADR 0030). */
export class PredictionRunQuery {
  /** The most runs in one response, latest first. */
  @toDecimal()
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}
