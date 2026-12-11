import { Transform } from 'class-transformer';
import { IsInt, IsNumber, Max, Min } from 'class-validator';

const DECIMAL = /^\d+(\.\d+)?$/;

/**
 * Turns a query value written as a plain decimal into a number. Any other
 * text stays text and fails the number check, where Number() would read an
 * empty value as 0 and "0x1" as 1.
 */
const toDecimal = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && DECIMAL.test(value) ? Number(value) : value,
  );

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
