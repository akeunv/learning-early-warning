import type { Database } from '../../src/database/database.module.js';
import {
  assessment,
  course,
  courseRun,
  enrollment,
  learner,
  material,
  submission,
} from '../../src/database/schema.js';

// Fixed IDs make the expected responses easy to read. The clock in the tests
// is 2026-03-01, between the first and the second assessment.
export const ids = {
  course: '10000000-0000-4000-8000-000000000001',
  openRun: '20000000-0000-4000-8000-000000000001',
  otherRun: '20000000-0000-4000-8000-000000000002',
  /** Enrolled in the open run; submitted the first assessment. */
  activeLearner: '30000000-0000-4000-8000-000000000001',
  /** Enrolled in the open run; the submission tests use this one. */
  submittingLearner: '30000000-0000-4000-8000-000000000002',
  /** No enrollments; the enrollment tests use this one. */
  newLearner: '30000000-0000-4000-8000-000000000003',
  /** Never enrolled anywhere and never changed by a test. */
  outsideLearner: '30000000-0000-4000-8000-000000000004',
  /** Enrolled in the open run, then unregistered. */
  leftLearner: '30000000-0000-4000-8000-000000000005',
  /** Enrolled in the open run, then unregistered; the re-enrollment test uses this one. */
  returningLearner: '30000000-0000-4000-8000-000000000006',
  firstMaterial: '40000000-0000-4000-8000-000000000001',
  secondMaterial: '40000000-0000-4000-8000-000000000002',
  firstAssessment: '50000000-0000-4000-8000-000000000001',
  secondAssessment: '50000000-0000-4000-8000-000000000002',
  exam: '50000000-0000-4000-8000-000000000003',
  otherRunAssessment: '50000000-0000-4000-8000-000000000004',
  unknown: '90000000-0000-4000-8000-000000000009',
} as const;

export const FIRST_SUBMITTED_AT = '2026-02-18T09:00:00.000Z';

export async function insertFixtures(database: Database): Promise<void> {
  await database.insert(course).values({ id: ids.course, code: 'C100' });
  await database.insert(courseRun).values([
    {
      id: ids.openRun,
      courseId: ids.course,
      code: '2026B',
      startDate: '2026-02-01',
      lengthDays: 240,
    },
    {
      id: ids.otherRun,
      courseId: ids.course,
      code: '2026J',
      startDate: '2026-10-01',
      lengthDays: 240,
    },
  ]);
  await database
    .insert(learner)
    .values(
      [
        ids.activeLearner,
        ids.submittingLearner,
        ids.newLearner,
        ids.outsideLearner,
        ids.leftLearner,
        ids.returningLearner,
      ].map((id) => ({ id })),
    );
  const registeredAt = new Date('2026-01-20T00:00:00Z');
  await database.insert(enrollment).values([
    { learnerId: ids.activeLearner, courseRunId: ids.openRun, registeredAt },
    {
      learnerId: ids.submittingLearner,
      courseRunId: ids.openRun,
      registeredAt,
    },
    {
      learnerId: ids.leftLearner,
      courseRunId: ids.openRun,
      registeredAt,
      unregisteredAt: new Date('2026-02-10T00:00:00Z'),
    },
    {
      learnerId: ids.returningLearner,
      courseRunId: ids.openRun,
      registeredAt,
      unregisteredAt: new Date('2026-02-10T00:00:00Z'),
    },
  ]);
  await database.insert(material).values([
    {
      id: ids.firstMaterial,
      courseRunId: ids.openRun,
      activityType: 'resource',
      title: 'Week 1 reading',
    },
    {
      id: ids.secondMaterial,
      courseRunId: ids.openRun,
      activityType: 'quiz',
      title: 'Week 1 quiz',
    },
  ]);
  await database.insert(assessment).values([
    {
      id: ids.firstAssessment,
      courseRunId: ids.openRun,
      assessmentType: 'TMA',
      dueAt: new Date('2026-02-20T00:00:00Z'),
      weight: 30,
    },
    {
      id: ids.secondAssessment,
      courseRunId: ids.openRun,
      assessmentType: 'TMA',
      dueAt: new Date('2026-03-20T00:00:00Z'),
      weight: 30,
    },
    {
      id: ids.exam,
      courseRunId: ids.openRun,
      assessmentType: 'Exam',
      dueAt: new Date('2026-06-01T00:00:00Z'),
      weight: 40,
    },
    {
      id: ids.otherRunAssessment,
      courseRunId: ids.otherRun,
      assessmentType: 'TMA',
      dueAt: new Date('2026-10-20T00:00:00Z'),
      weight: 100,
    },
  ]);
  await database.insert(submission).values({
    assessmentId: ids.firstAssessment,
    learnerId: ids.activeLearner,
    submittedAt: new Date(FIRST_SUBMITTED_AT),
    score: 72,
  });
}
