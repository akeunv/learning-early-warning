import { generateSyntheticData } from './synthetic-data.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('generateSyntheticData', () => {
  const data = generateSyntheticData({ learnerCount: 200, seed: 7 });

  it('returns the same data for the same seed', () => {
    expect(generateSyntheticData({ learnerCount: 200, seed: 7 })).toEqual(data);
  });

  it('returns different data for a different seed', () => {
    const other = generateSyntheticData({ learnerCount: 200, seed: 8 });
    expect(other.learners[0]?.id).not.toBe(data.learners[0]?.id);
  });

  it('makes the requested number of learners', () => {
    expect(data.learners).toHaveLength(200);
  });

  it('makes unique random-format UUIDs for every row', () => {
    const ids = [
      ...data.courses,
      ...data.courseRuns,
      ...data.learners,
      ...data.enrollments,
      ...data.materials,
      ...data.assessments,
      ...data.submissions,
    ].map((row) => row.id);

    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(UUID_PATTERN);
    }
  });

  it('enrolls every learner at most once per course run, in existing runs', () => {
    const runIds = new Set(data.courseRuns.map((run) => run.id));
    const learnerIds = new Set(data.learners.map((learner) => learner.id));
    const pairs = data.enrollments.map(
      (row) => `${row.learnerId}/${row.courseRunId}`,
    );

    expect(new Set(pairs).size).toBe(pairs.length);
    for (const row of data.enrollments) {
      expect(runIds.has(row.courseRunId)).toBe(true);
      expect(learnerIds.has(row.learnerId)).toBe(true);
    }
  });

  it('submits only for assessments of runs the learner enrolled in, once each', () => {
    const runOfAssessment = new Map(
      data.assessments.map((row) => [row.id, row.courseRunId]),
    );
    const enrolled = new Set(
      data.enrollments.map((row) => `${row.learnerId}/${row.courseRunId}`),
    );
    const pairs = data.submissions.map(
      (row) => `${row.assessmentId}/${row.learnerId}`,
    );

    expect(data.submissions.length).toBeGreaterThan(0);
    expect(new Set(pairs).size).toBe(pairs.length);
    for (const row of data.submissions) {
      const runId = runOfAssessment.get(row.assessmentId);
      expect(enrolled.has(`${row.learnerId}/${String(runId)}`)).toBe(true);
    }
  });

  it('creates every learner before the learner registers', () => {
    const createdAt = new Map(
      data.learners.map((row) => [row.id, row.createdAt.getTime()]),
    );
    for (const row of data.enrollments) {
      expect(createdAt.get(row.learnerId)).toBeLessThanOrEqual(
        row.registeredAt.getTime(),
      );
    }
  });

  it('gives every course run assessment weights that add up to 100', () => {
    for (const run of data.courseRuns) {
      const total = data.assessments
        .filter((row) => row.courseRunId === run.id)
        .reduce((sum, row) => sum + row.weight, 0);
      expect(total).toBe(100);
    }
  });

  it('places no submission after the reference date', () => {
    const asOf = new Date('2026-06-01T00:00:00Z');
    const early = generateSyntheticData({ learnerCount: 50, seed: 1, asOf });
    for (const row of early.submissions) {
      expect(row.submittedAt.getTime()).toBeLessThanOrEqual(asOf.getTime());
    }
  });

  it('rejects a learner count below 1', () => {
    expect(() => generateSyntheticData({ learnerCount: 0, seed: 1 })).toThrow(
      /learnerCount must be a positive integer/,
    );
  });
});
