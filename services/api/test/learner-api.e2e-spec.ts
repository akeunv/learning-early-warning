import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DATABASE, type Database } from '../src/database/database.module.js';
import { FIRST_SUBMITTED_AT, ids, insertFixtures } from './support/fixtures.js';
import { createTestApp } from './support/test-app.js';
import { createTestDatabase } from './support/test-database.js';

const PROBLEM_JSON = /application\/problem\+json/;

describe('Learner API (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createTestApp(await createTestDatabase());
    await insertFixtures(app.get<Database>(DATABASE));
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  describe('GET /course-runs', () => {
    it('lists the course runs with their course code', async () => {
      const response = await http().get('/course-runs').expect(200);
      expect(response.body).toEqual([
        {
          id: ids.openRun,
          courseCode: 'C100',
          code: '2026B',
          startDate: '2026-02-01',
          lengthDays: 240,
        },
        {
          id: ids.otherRun,
          courseCode: 'C100',
          code: '2026J',
          startDate: '2026-10-01',
          lengthDays: 240,
        },
      ]);
    });
  });

  describe('POST /learners/:learnerId/enrollments', () => {
    it('enrolls the learner and returns 201', async () => {
      const response = await http()
        .post(`/learners/${ids.newLearner}/enrollments`)
        .send({ courseRunId: ids.otherRun })
        .expect(201);
      expect(response.body).toEqual({
        id: expect.any(String),
        courseRunId: ids.otherRun,
        registeredAt: '2026-03-01T00:00:00.000Z',
        unregisteredAt: null,
      });

      const list = await http()
        .get(`/learners/${ids.newLearner}/enrollments`)
        .expect(200);
      expect(list.body).toEqual([response.body]);
    });

    it('enrolls an unregistered learner again in the same course run', async () => {
      const response = await http()
        .post(`/learners/${ids.returningLearner}/enrollments`)
        .send({ courseRunId: ids.openRun })
        .expect(201);
      expect(response.body).toMatchObject({
        courseRunId: ids.openRun,
        registeredAt: '2026-03-01T00:00:00.000Z',
        unregisteredAt: null,
      });

      await http()
        .get(
          `/learners/${ids.returningLearner}/course-runs/${ids.openRun}/materials`,
        )
        .expect(200);
    });

    it('returns 409 when the learner is already enrolled', async () => {
      const response = await http()
        .post(`/learners/${ids.activeLearner}/enrollments`)
        .send({ courseRunId: ids.openRun })
        .expect(409)
        .expect('Content-Type', PROBLEM_JSON);
      expect(response.body).toMatchObject({
        title: 'Conflict',
        status: 409,
        instance: `/learners/${ids.activeLearner}/enrollments`,
      });
    });

    it.each([
      ['learner', ids.unknown, ids.openRun],
      ['course run', ids.outsideLearner, ids.unknown],
    ])('returns 404 for an unknown %s', async (_case, learnerId, runId) => {
      await http()
        .post(`/learners/${learnerId}/enrollments`)
        .send({ courseRunId: runId })
        .expect(404)
        .expect('Content-Type', PROBLEM_JSON);
    });

    it('returns 400 for a learner ID that is not a UUID', async () => {
      const response = await http()
        .post('/learners/not-a-uuid/enrollments')
        .send({ courseRunId: ids.openRun })
        .expect(400)
        .expect('Content-Type', PROBLEM_JSON);
      expect(response.body).toMatchObject({
        title: 'Bad Request',
        status: 400,
      });
    });

    it('returns 400 with field errors for a missing or unknown field', async () => {
      const response = await http()
        .post(`/learners/${ids.outsideLearner}/enrollments`)
        .send({ courseRun: ids.openRun })
        .expect(400)
        .expect('Content-Type', PROBLEM_JSON);
      expect(response.body).toMatchObject({
        detail: 'The request is not valid.',
        errors: expect.arrayContaining([
          expect.objectContaining({ field: 'courseRunId' }),
          expect.objectContaining({ field: 'courseRun' }),
        ]),
      });
    });
  });

  describe('GET /learners/:learnerId/enrollments', () => {
    it('lists the enrollments of the learner', async () => {
      const response = await http()
        .get(`/learners/${ids.leftLearner}/enrollments`)
        .expect(200);
      expect(response.body).toEqual([
        {
          id: expect.any(String),
          courseRunId: ids.openRun,
          registeredAt: '2026-01-20T00:00:00.000Z',
          unregisteredAt: '2026-02-10T00:00:00.000Z',
        },
      ]);
    });

    it('returns 404 for an unknown learner', async () => {
      await http().get(`/learners/${ids.unknown}/enrollments`).expect(404);
    });
  });

  describe('GET /learners/:learnerId/course-runs/:courseRunId/materials', () => {
    it('lists the materials of a run the learner is enrolled in', async () => {
      const response = await http()
        .get(
          `/learners/${ids.activeLearner}/course-runs/${ids.openRun}/materials`,
        )
        .expect(200);
      expect(response.body).toEqual([
        {
          id: ids.firstMaterial,
          activityType: 'resource',
          title: 'Week 1 reading',
        },
        { id: ids.secondMaterial, activityType: 'quiz', title: 'Week 1 quiz' },
      ]);
    });

    it.each([
      ['not enrolled', ids.outsideLearner],
      ['unregistered', ids.leftLearner],
    ])('returns 403 for a learner who is %s', async (_case, learnerId) => {
      await http()
        .get(`/learners/${learnerId}/course-runs/${ids.openRun}/materials`)
        .expect(403)
        .expect('Content-Type', PROBLEM_JSON);
    });

    it('returns 404 for an unknown course run', async () => {
      await http()
        .get(
          `/learners/${ids.activeLearner}/course-runs/${ids.unknown}/materials`,
        )
        .expect(404);
    });
  });

  describe('POST /learners/:learnerId/submissions', () => {
    it('records the submission and returns 201', async () => {
      const response = await http()
        .post(`/learners/${ids.submittingLearner}/submissions`)
        .send({ assessmentId: ids.secondAssessment })
        .expect(201);
      expect(response.body).toEqual({
        id: expect.any(String),
        assessmentId: ids.secondAssessment,
        submittedAt: '2026-03-01T00:00:00.000Z',
        score: null,
      });
    });

    it('returns 409 for a second submission of the same assessment', async () => {
      await http()
        .post(`/learners/${ids.activeLearner}/submissions`)
        .send({ assessmentId: ids.firstAssessment })
        .expect(409)
        .expect('Content-Type', PROBLEM_JSON);
    });

    it.each([
      [
        'not enrolled in the run',
        ids.submittingLearner,
        ids.otherRunAssessment,
      ],
      ['unregistered from the run', ids.leftLearner, ids.secondAssessment],
    ])(
      'returns 403 for a learner %s',
      async (_case, learnerId, assessmentId) => {
        await http()
          .post(`/learners/${learnerId}/submissions`)
          .send({ assessmentId })
          .expect(403);
      },
    );

    it('returns 404 for an unknown assessment', async () => {
      await http()
        .post(`/learners/${ids.submittingLearner}/submissions`)
        .send({ assessmentId: ids.unknown })
        .expect(404);
    });
  });

  describe('GET /learners/:learnerId/course-runs/:courseRunId/progress', () => {
    it('reports each assessment and the next one due', async () => {
      const response = await http()
        .get(
          `/learners/${ids.activeLearner}/course-runs/${ids.openRun}/progress`,
        )
        .expect(200);
      expect(response.body).toEqual({
        courseRunId: ids.openRun,
        assessmentCount: 3,
        submittedCount: 1,
        nextDue: {
          assessmentId: ids.secondAssessment,
          dueAt: '2026-03-20T00:00:00.000Z',
        },
        assessments: [
          {
            id: ids.firstAssessment,
            assessmentType: 'TMA',
            dueAt: '2026-02-20T00:00:00.000Z',
            weight: 30,
            submittedAt: FIRST_SUBMITTED_AT,
            score: 72,
          },
          {
            id: ids.secondAssessment,
            assessmentType: 'TMA',
            dueAt: '2026-03-20T00:00:00.000Z',
            weight: 30,
            submittedAt: null,
            score: null,
          },
          {
            id: ids.exam,
            assessmentType: 'Exam',
            dueAt: '2026-06-01T00:00:00.000Z',
            weight: 40,
            submittedAt: null,
            score: null,
          },
        ],
      });
    });

    it('returns 403 for a learner who is not enrolled', async () => {
      await http()
        .get(
          `/learners/${ids.outsideLearner}/course-runs/${ids.openRun}/progress`,
        )
        .expect(403);
    });
  });
});
