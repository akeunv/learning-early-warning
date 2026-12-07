import type {
  assessment,
  course,
  courseRun,
  enrollment,
  learner,
  material,
  submission,
} from '../database/schema.js';

// Synthetic rows shaped like OULAD: a few courses with two runs a year,
// materials, assessments of three kinds, and learners who enroll, sometimes
// leave, and submit most of their assessments. No row comes from real people.

export interface SyntheticDataOptions {
  learnerCount: number;
  /** The same seed gives the same rows, IDs included. */
  seed: number;
  /** Nothing happens after this time: no submission, no unregistration. */
  asOf?: Date;
}

export interface SyntheticData {
  courses: (typeof course.$inferSelect)[];
  courseRuns: (typeof courseRun.$inferSelect)[];
  learners: (typeof learner.$inferSelect)[];
  enrollments: (typeof enrollment.$inferSelect)[];
  materials: (typeof material.$inferSelect)[];
  assessments: (typeof assessment.$inferSelect)[];
  submissions: (typeof submission.$inferSelect)[];
}

const DEFAULT_AS_OF = new Date('2026-12-01T00:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const COURSE_CODES = ['C101', 'C102', 'C103', 'C104', 'C105', 'C106', 'C107'];
const RUNS = [
  { code: '2026B', startDate: '2026-02-01' },
  { code: '2026J', startDate: '2026-10-01' },
];
const REGISTRATION_OPENS_DAYS = 30;
const MATERIALS_PER_RUN = 20;
const ACTIVITY_TYPES = [
  'resource',
  'oucontent',
  'url',
  'forumng',
  'quiz',
  'subpage',
];
/** When each assessment is due, as a share of the run's length; weights add up to 100. */
const ASSESSMENT_PLAN = [
  { assessmentType: 'TMA', dueShare: 0.15, weight: 15 },
  { assessmentType: 'CMA', dueShare: 0.25, weight: 5 },
  { assessmentType: 'TMA', dueShare: 0.35, weight: 15 },
  { assessmentType: 'TMA', dueShare: 0.55, weight: 15 },
  { assessmentType: 'CMA', dueShare: 0.65, weight: 5 },
  { assessmentType: 'TMA', dueShare: 0.75, weight: 15 },
  { assessmentType: 'Exam', dueShare: 1, weight: 30 },
] as const;
const SECOND_RUN_SHARE = 0.2;
const UNREGISTER_SHARE = 0.1;

export function generateSyntheticData(
  options: SyntheticDataOptions,
): SyntheticData {
  const { learnerCount, seed, asOf = DEFAULT_AS_OF } = options;
  if (!Number.isInteger(learnerCount) || learnerCount < 1) {
    throw new Error('learnerCount must be a positive integer.');
  }
  const random = createRandom(seed);
  const newId = () => randomUuid(random);
  const between = (min: number, max: number) =>
    min + Math.floor(random() * (max - min + 1));

  const courses = COURSE_CODES.map((code) => ({ id: newId(), code }));
  const courseRuns = courses.flatMap((created) =>
    RUNS.map((run) => ({
      id: newId(),
      courseId: created.id,
      code: run.code,
      startDate: run.startDate,
      lengthDays: between(240, 270),
    })),
  );

  const materials = courseRuns.flatMap((run) =>
    Array.from({ length: MATERIALS_PER_RUN }, (_unused, index) => {
      const activityType =
        ACTIVITY_TYPES[index % ACTIVITY_TYPES.length] ?? 'resource';
      return {
        id: newId(),
        courseRunId: run.id,
        activityType,
        title: `Week ${String(Math.floor(index / 2) + 1)} ${activityType}`,
      };
    }),
  );

  const assessments = courseRuns.flatMap((run) =>
    ASSESSMENT_PLAN.map((plan) => ({
      id: newId(),
      courseRunId: run.id,
      assessmentType: plan.assessmentType,
      dueAt: addDays(
        startOf(run.startDate),
        Math.round(run.lengthDays * plan.dueShare),
      ),
      weight: plan.weight,
    })),
  );

  const openRuns = courseRuns.filter(
    (run) => addDays(startOf(run.startDate), -REGISTRATION_OPENS_DAYS) <= asOf,
  );
  if (openRuns.length === 0) {
    throw new Error('asOf is before every course run opens for registration.');
  }

  const learners: SyntheticData['learners'] = [];
  const enrollments: SyntheticData['enrollments'] = [];
  const submissions: SyntheticData['submissions'] = [];

  for (let index = 0; index < learnerCount; index += 1) {
    const learnerId = newId();
    const engagement = 0.5 + random() * 0.5;
    const registrations = pickRuns(openRuns, random).map((run) => ({
      run,
      registeredAt: minDate(
        addDays(startOf(run.startDate), -between(0, REGISTRATION_OPENS_DAYS)),
        asOf,
      ),
    }));
    // The learner signs up some days before the first registration.
    const firstRegistration = Math.min(
      ...registrations.map((row) => row.registeredAt.getTime()),
    );
    const created = {
      id: learnerId,
      createdAt: addDays(new Date(firstRegistration), -between(0, 60)),
    };
    learners.push(created);

    for (const { run, registeredAt } of registrations) {
      const start = startOf(run.startDate);
      const leftAt =
        random() < UNREGISTER_SHARE
          ? addDays(start, between(1, Math.floor(run.lengthDays / 2)))
          : null;
      const unregisteredAt = leftAt && leftAt <= asOf ? leftAt : null;
      enrollments.push({
        id: newId(),
        learnerId: created.id,
        courseRunId: run.id,
        registeredAt,
        unregisteredAt,
      });

      for (const due of assessments) {
        const isOpen =
          due.courseRunId === run.id &&
          due.dueAt <= asOf &&
          (unregisteredAt === null || unregisteredAt > due.dueAt);
        if (!isOpen || random() >= engagement) {
          continue;
        }
        submissions.push({
          id: newId(),
          assessmentId: due.id,
          learnerId: created.id,
          submittedAt: new Date(
            due.dueAt.getTime() - between(1, 5 * 24) * 60 * 60 * 1000,
          ),
          score: between(40, 100),
        });
      }
    }
  }

  return {
    courses,
    courseRuns,
    learners,
    enrollments,
    materials,
    assessments,
    submissions,
  };
}

/** One run for most learners, two different runs for some. */
function pickRuns<T>(runs: T[], random: () => number): T[] {
  const first = Math.floor(random() * runs.length);
  const picked = [runs[first]];
  if (runs.length > 1 && random() < SECOND_RUN_SHARE) {
    const offset = 1 + Math.floor(random() * (runs.length - 1));
    picked.push(runs[(first + offset) % runs.length]);
  }
  return picked.filter((run): run is T => run !== undefined);
}

/** mulberry32: a small seeded generator; enough for test data, not for security. */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** A version 4 UUID whose random bits come from the seeded generator. */
function randomUuid(random: () => number): string {
  const bytes = Array.from({ length: 16 }, () => Math.floor(random() * 256));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

function startOf(date: string): Date {
  return new Date(`${date}T12:00:00Z`);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function minDate(left: Date, right: Date): Date {
  return left <= right ? left : right;
}
