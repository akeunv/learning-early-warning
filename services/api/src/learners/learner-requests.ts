import { IsUUID } from 'class-validator';

export class CreateEnrollmentRequest {
  @IsUUID('all')
  courseRunId: string;
}

export class CreateSubmissionRequest {
  @IsUUID('all')
  assessmentId: string;
}
