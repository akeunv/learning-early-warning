import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import { Clock } from '../common/clock.js';
import { DATABASE, type Database } from '../database/database.module.js';
import {
  assessment,
  courseRun,
  enrollment,
  learner,
  material,
  submission,
} from '../database/schema.js';

export interface EnrollmentView {
  id: string;
  courseRunId: string;
  registeredAt: Date;
  unregisteredAt: Date | null;
}

export interface MaterialView {
  id: string;
  activityType: string;
  title: string;
}

export interface SubmissionView {
  id: string;
  assessmentId: string;
  submittedAt: Date;
  score: number | null;
}

export interface AssessmentProgress {
  id: string;
  assessmentType: 'TMA' | 'CMA' | 'Exam';
  dueAt: Date;
  weight: number;
  submittedAt: Date | null;
  score: number | null;
}

export interface CourseRunProgress {
  courseRunId: string;
  assessmentCount: number;
  submittedCount: number;
  /** The earliest assessment that is not submitted and not yet past due. */
  nextDue: { assessmentId: string; dueAt: Date } | null;
  assessments: AssessmentProgress[];
}

const enrollmentColumns = {
  id: enrollment.id,
  courseRunId: enrollment.courseRunId,
  registeredAt: enrollment.registeredAt,
  unregisteredAt: enrollment.unregisteredAt,
};

const submissionColumns = {
  id: submission.id,
  assessmentId: submission.assessmentId,
  submittedAt: submission.submittedAt,
  score: submission.score,
};

/**
 * What a learner does in the service: enroll, read materials, submit
 * assessments and follow progress. A learner reaches the materials and
 * assessments of a course run only while enrolled in it.
 */
@Injectable()
export class LearnersService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly clock: Clock,
  ) {}

  async enroll(
    learnerId: string,
    courseRunId: string,
  ): Promise<EnrollmentView> {
    await this.requireLearner(learnerId);
    await this.requireCourseRun(courseRunId);

    // A learner who unregistered enrolls again in the same row; an active
    // enrollment matches no row, so nothing comes back and the answer is 409.
    const now = this.clock.now();
    const [created] = await this.database
      .insert(enrollment)
      .values({ learnerId, courseRunId, registeredAt: now })
      .onConflictDoUpdate({
        target: [enrollment.learnerId, enrollment.courseRunId],
        set: { registeredAt: now, unregisteredAt: null },
        setWhere: isNotNull(enrollment.unregisteredAt),
      })
      .returning(enrollmentColumns);
    if (!created) {
      throw new ConflictException(
        `Learner ${learnerId} is already enrolled in course run ${courseRunId}.`,
      );
    }
    return created;
  }

  async listEnrollments(learnerId: string): Promise<EnrollmentView[]> {
    await this.requireLearner(learnerId);
    return this.database
      .select(enrollmentColumns)
      .from(enrollment)
      .where(eq(enrollment.learnerId, learnerId))
      .orderBy(asc(enrollment.registeredAt), asc(enrollment.id));
  }

  async listMaterials(
    learnerId: string,
    courseRunId: string,
  ): Promise<MaterialView[]> {
    await this.requireLearner(learnerId);
    await this.requireCourseRun(courseRunId);
    await this.requireActiveEnrollment(learnerId, courseRunId);
    return this.database
      .select({
        id: material.id,
        activityType: material.activityType,
        title: material.title,
      })
      .from(material)
      .where(eq(material.courseRunId, courseRunId))
      .orderBy(asc(material.id));
  }

  async submit(
    learnerId: string,
    assessmentId: string,
  ): Promise<SubmissionView> {
    await this.requireLearner(learnerId);
    const [target] = await this.database
      .select({ courseRunId: assessment.courseRunId })
      .from(assessment)
      .where(eq(assessment.id, assessmentId));
    if (!target) {
      throw new NotFoundException(`Assessment ${assessmentId} was not found.`);
    }
    await this.requireActiveEnrollment(learnerId, target.courseRunId);

    const [created] = await this.database
      .insert(submission)
      .values({ assessmentId, learnerId, submittedAt: this.clock.now() })
      .onConflictDoNothing({
        target: [submission.assessmentId, submission.learnerId],
      })
      .returning(submissionColumns);
    if (!created) {
      throw new ConflictException(
        `Learner ${learnerId} has already submitted assessment ${assessmentId}.`,
      );
    }
    return created;
  }

  async progress(
    learnerId: string,
    courseRunId: string,
  ): Promise<CourseRunProgress> {
    await this.requireLearner(learnerId);
    await this.requireCourseRun(courseRunId);
    await this.requireActiveEnrollment(learnerId, courseRunId);

    const assessments = await this.database
      .select({
        id: assessment.id,
        assessmentType: assessment.assessmentType,
        dueAt: assessment.dueAt,
        weight: assessment.weight,
        submittedAt: submission.submittedAt,
        score: submission.score,
      })
      .from(assessment)
      .leftJoin(
        submission,
        and(
          eq(submission.assessmentId, assessment.id),
          eq(submission.learnerId, learnerId),
        ),
      )
      .where(eq(assessment.courseRunId, courseRunId))
      .orderBy(asc(assessment.dueAt), asc(assessment.id));

    const now = this.clock.now().getTime();
    const next = assessments.find(
      (row) => row.submittedAt === null && row.dueAt.getTime() > now,
    );
    return {
      courseRunId,
      assessmentCount: assessments.length,
      submittedCount: assessments.filter((row) => row.submittedAt !== null)
        .length,
      nextDue: next ? { assessmentId: next.id, dueAt: next.dueAt } : null,
      assessments,
    };
  }

  private async requireLearner(learnerId: string): Promise<void> {
    const [found] = await this.database
      .select({ id: learner.id })
      .from(learner)
      .where(eq(learner.id, learnerId));
    if (!found) {
      throw new NotFoundException(`Learner ${learnerId} was not found.`);
    }
  }

  private async requireCourseRun(courseRunId: string): Promise<void> {
    const [found] = await this.database
      .select({ id: courseRun.id })
      .from(courseRun)
      .where(eq(courseRun.id, courseRunId));
    if (!found) {
      throw new NotFoundException(`Course run ${courseRunId} was not found.`);
    }
  }

  private async requireActiveEnrollment(
    learnerId: string,
    courseRunId: string,
  ): Promise<void> {
    const [found] = await this.database
      .select({ id: enrollment.id })
      .from(enrollment)
      .where(
        and(
          eq(enrollment.learnerId, learnerId),
          eq(enrollment.courseRunId, courseRunId),
          isNull(enrollment.unregisteredAt),
        ),
      );
    if (!found) {
      throw new ForbiddenException(
        `Learner ${learnerId} is not enrolled in course run ${courseRunId}.`,
      );
    }
  }
}
