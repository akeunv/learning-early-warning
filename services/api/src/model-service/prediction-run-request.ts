import { IsISO8601, IsUUID, Matches } from 'class-validator';

export class StartPredictionRunRequest {
  @IsUUID('all')
  courseRunId: string;

  /** The cutoff date (ADR 0022): a UTC calendar date such as 2026-11-12. */
  @Matches(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/, {
    message: 'asOfDate must be a date such as 2026-11-12',
  })
  @IsISO8601({ strict: true }, { message: 'asOfDate must be a real date' })
  asOfDate: string;
}
