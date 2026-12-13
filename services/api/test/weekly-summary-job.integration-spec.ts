import { UnrecoverableError, type Worker } from 'bullmq';
import { asc, eq } from 'drizzle-orm';
import { inject } from 'vitest';
import {
  createDatabase,
  type DatabaseConnection,
} from '../src/database/database.module.js';
import {
  enrollment,
  predictionRun,
  riskPrediction,
  weeklySummary,
} from '../src/database/schema.js';
import type { RetryPolicy } from '../src/learning-events/learning-event-queue.js';
import {
  checkWeeklySummaryInput,
  type WeeklySummaryInput,
} from '../src/weekly-summaries/weekly-summary-contract.js';
import {
  enqueueWeeklySummary,
  openWeeklySummaryQueue,
  requeueWeeklySummary,
  startWeeklySummaryWorker,
  type WeeklySummaryQueue,
  writeWeeklySummaries,
} from '../src/weekly-summaries/weekly-summary-job.js';
import type {
  WeeklySummaryResponse,
  WeeklySummaryWriter,
} from '../src/weekly-summaries/weekly-summary-writer.js';
import { ids, insertFixtures } from './support/fixtures.js';
import { testQueuePrefix } from './support/test-app.js';
import { createTestDatabase } from './support/test-database.js';

const RUN_ID = '80000000-0000-4000-8000-000000000001';
const OLDER_RUN_ID = '80000000-0000-4000-8000-000000000002';
const MODEL = 'claude-haiku-5-5-20261201';
const USAGE = { inputTokens: 310, outputTokens: 42 };
const FAST_RETRIES: RetryPolicy = { attempts: 3, backoffDelayMs: 10 };

/** Risk scores of the run, by learner: three at or above 0.5, one below. */
const scoreOf: Record<string, number> = {
  [ids.activeLearner]: 0.9,
  [ids.submittingLearner]: 0.7,
  [ids.leftLearner]: 0.5,
  [ids.returningLearner]: 0.3,
};

function answer(text: string): WeeklySummaryResponse {
  return { status: 'answered', text, model: MODEL, usage: USAGE };
}

function summaryOf(input: WeeklySummaryInput): string {
  return `Summary for a risk score of ${String(input.riskScore)}.`;
}

type Script = (
  input: WeeklySummaryInput,
  call: number,
) => WeeklySummaryResponse | Error;

/** Answers with a valid summary unless the script says otherwise, and keeps the inputs. */
class FakeWriter implements WeeklySummaryWriter {
  readonly inputs: WeeklySummaryInput[] = [];

  constructor(private readonly script?: Script) {}

  write(input: WeeklySummaryInput): Promise<WeeklySummaryResponse> {
    this.inputs.push(input);
    const response = this.script?.(input, this.inputs.length) ?? valid(input);
    return response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response);
  }

  scores(): number[] {
    return this.inputs.map((input) => input.riskScore);
  }
}

function valid(input: WeeklySummaryInput): WeeklySummaryResponse {
  return answer(JSON.stringify({ summary: summaryOf(input) }));
}

describe('Weekly summary job (integration)', () => {
  let connection: DatabaseConnection;
  const predictionOf = new Map<string, string>();

  beforeAll(async () => {
    connection = createDatabase(await createTestDatabase());
    const { database } = connection;
    await insertFixtures(database);
    const enrollments = await database
      .select({ id: enrollment.id, learnerId: enrollment.learnerId })
      .from(enrollment)
      .where(eq(enrollment.courseRunId, ids.openRun));

    const prediction = (
      enrollmentId: string,
      learnerId: string,
      asOfDate: string,
      riskScore: number,
    ) => ({
      enrollmentId,
      learnerId,
      courseRunId: ids.openRun,
      asOfDate,
      modelVersion: 'v2',
      riskScore,
      features: {
        days_since_start: asOfDate === '2026-02-15' ? 14 : 7,
        click_count_total: Math.round((1 - riskScore) * 100),
        active_day_count: 1,
        click_count_last_7_days: 0,
        days_since_last_activity: 6,
      },
      riskReasons: [{ feature: 'click_count_last_7_days' as const, value: 0 }],
    });
    const rows = await database
      .insert(riskPrediction)
      .values([
        ...enrollments.map((row) =>
          prediction(
            row.id,
            row.learnerId,
            '2026-02-15',
            scoreOf[row.learnerId] ?? 0,
          ),
        ),
        // The older run: never summarized by the job of the latest run.
        ...enrollments.map((row) =>
          prediction(row.id, row.learnerId, '2026-02-08', 0.95),
        ),
      ])
      .returning({
        id: riskPrediction.id,
        learnerId: riskPrediction.learnerId,
        asOfDate: riskPrediction.asOfDate,
      });
    for (const row of rows) {
      if (row.asOfDate === '2026-02-15') {
        predictionOf.set(row.learnerId, row.id);
      }
    }

    const run = (id: string, asOfDate: string) => ({
      id,
      courseRunId: ids.openRun,
      asOfDate,
      modelVersion: 'v2',
      learnerCount: 4,
      newPredictionCount: 4,
      startedAt: new Date(`${asOfDate}T03:00:00Z`),
      finishedAt: new Date(`${asOfDate}T03:00:01Z`),
    });
    await database
      .insert(predictionRun)
      .values([run(RUN_ID, '2026-02-15'), run(OLDER_RUN_ID, '2026-02-08')]);
  });

  afterAll(async () => {
    await connection.pool.end();
  });

  beforeEach(async () => {
    await connection.database.delete(weeklySummary);
  });

  function write(writer: WeeklySummaryWriter, maxLearners = 50) {
    return writeWeeklySummaries(
      { database: connection.database, writer, maxLearners },
      RUN_ID,
    );
  }

  async function storedSummaries() {
    return connection.database
      .select()
      .from(weeklySummary)
      .orderBy(asc(weeklySummary.summary));
  }

  describe('writeWeeklySummaries', () => {
    it('summarizes the run at or above 0.5, highest score first', async () => {
      const writer = new FakeWriter();
      await expect(write(writer)).resolves.toEqual({
        written: 3,
        alreadyWritten: 0,
        refused: 0,
        malformed: 0,
      });
      expect(writer.scores()).toEqual([0.9, 0.7, 0.5]);
    });

    it('stores each summary with its prediction, the model and the contract version', async () => {
      await write(new FakeWriter());

      const rows = await storedSummaries();
      expect(rows).toHaveLength(3);
      for (const [learnerId, score] of [
        [ids.activeLearner, 0.9],
        [ids.submittingLearner, 0.7],
        [ids.leftLearner, 0.5],
      ] as const) {
        expect(rows).toContainEqual(
          expect.objectContaining({
            riskPredictionId: predictionOf.get(learnerId),
            summary: `Summary for a risk score of ${String(score)}.`,
            model: MODEL,
            promptVersion: 'v1',
          }),
        );
      }
    });

    it('sends the values of each prediction as an input that passes the contract', async () => {
      const writer = new FakeWriter();
      await write(writer, 1);

      expect(writer.inputs).toEqual([
        {
          features: {
            days_since_start: 14,
            click_count_total: 10,
            active_day_count: 1,
            click_count_last_7_days: 0,
            days_since_last_activity: 6,
          },
          riskScore: 0.9,
          riskReasons: [{ feature: 'click_count_last_7_days', value: 0 }],
        },
      ]);
      expect(checkWeeklySummaryInput(writer.inputs[0]).valid).toBe(true);
    });

    it('stops at the number of learners in the settings', async () => {
      const writer = new FakeWriter();
      await expect(write(writer, 2)).resolves.toMatchObject({ written: 2 });
      expect(writer.scores()).toEqual([0.9, 0.7]);
    });

    it('calls the writer again only for predictions without a summary', async () => {
      await write(new FakeWriter(), 1);

      const writer = new FakeWriter();
      await expect(write(writer)).resolves.toEqual({
        written: 2,
        alreadyWritten: 1,
        refused: 0,
        malformed: 0,
      });
      expect(writer.scores()).toEqual([0.7, 0.5]);
      await expect(write(new FakeWriter())).resolves.toMatchObject({
        written: 0,
        alreadyWritten: 3,
      });
    });

    it('leaves a refused prediction without a summary and goes on', async () => {
      const writer = new FakeWriter((input) =>
        input.riskScore === 0.7
          ? { status: 'refused', model: MODEL, usage: USAGE }
          : valid(input),
      );
      await expect(write(writer)).resolves.toEqual({
        written: 2,
        alreadyWritten: 0,
        refused: 1,
        malformed: 0,
      });
      expect(
        (await storedSummaries()).map((row) => row.riskPredictionId),
      ).not.toContain(predictionOf.get(ids.submittingLearner));
    });

    it.each([
      ['text that is not JSON', 'No clicks in the last 7 days.'],
      ['an empty summary', '{"summary":""}'],
      [
        'a summary over 400 characters',
        JSON.stringify({ summary: 'a'.repeat(401) }),
      ],
      [
        'a field outside the contract',
        '{"summary":"Quiet.","confidence":"high"}',
      ],
      ['a cut-off answer', '{"summary":"Quiet for'],
    ])('stores no summary for %s and goes on', async (_case, text) => {
      const writer = new FakeWriter((input) =>
        input.riskScore === 0.7 ? answer(text) : valid(input),
      );
      await expect(write(writer)).resolves.toEqual({
        written: 2,
        alreadyWritten: 0,
        refused: 0,
        malformed: 1,
      });
      expect(writer.inputs).toHaveLength(3);
      expect((await storedSummaries()).map((row) => row.summary)).not.toContain(
        text,
      );
    });

    it('throws when a call fails, and keeps the summaries stored before it', async () => {
      const failure = new Error('Rate limited.');
      const writer = new FakeWriter((input) =>
        input.riskScore === 0.7 ? failure : valid(input),
      );
      await expect(write(writer)).rejects.toBe(failure);
      expect(
        (await storedSummaries()).map((row) => row.riskPredictionId),
      ).toEqual([predictionOf.get(ids.activeLearner)]);
    });

    it('fails without a retry for a run that does not exist', async () => {
      const writer = new FakeWriter();
      await expect(
        writeWeeklySummaries(
          { database: connection.database, writer, maxLearners: 50 },
          ids.unknown,
        ),
      ).rejects.toBeInstanceOf(UnrecoverableError);
      expect(writer.inputs).toEqual([]);
    });
  });

  describe('queue and worker', () => {
    let queue: WeeklySummaryQueue;
    let worker: Worker | undefined;

    beforeEach(() => {
      queue = openWeeklySummaryQueue(inject('redisUrl'), testQueuePrefix());
    });

    afterEach(async () => {
      await worker?.close();
      worker = undefined;
      await queue.obliterate({ force: true });
      await queue.close();
    });

    function startWorker(writer: WeeklySummaryWriter): void {
      worker = startWeeklySummaryWorker({
        redisUrl: inject('redisUrl'),
        prefix: queue.opts.prefix,
        database: connection.database,
        writer,
        maxLearners: 50,
      });
    }

    async function waitForState(state: 'completed' | 'failed'): Promise<void> {
      await vi.waitFor(
        async () => {
          expect(await queue.getJobState(RUN_ID)).toBe(state);
        },
        { timeout: 10_000, interval: 50 },
      );
    }

    it('adds one job per run, with the run record ID as the job ID', async () => {
      await enqueueWeeklySummary(queue, RUN_ID, FAST_RETRIES);
      await enqueueWeeklySummary(queue, RUN_ID, FAST_RETRIES);

      const jobs = await queue.getJobs(['waiting']);
      expect(jobs.map((job) => [job.id, job.data])).toEqual([
        [RUN_ID, { predictionRunId: RUN_ID }],
      ]);
    });

    it('adds a finished run again for an operator, but not a waiting one', async () => {
      await enqueueWeeklySummary(queue, RUN_ID, FAST_RETRIES);
      await expect(
        requeueWeeklySummary(queue, RUN_ID, FAST_RETRIES),
      ).resolves.toBe('already-queued');

      const refusing = new FakeWriter((input) =>
        input.riskScore === 0.7
          ? { status: 'refused', model: MODEL, usage: USAGE }
          : valid(input),
      );
      startWorker(refusing);
      await waitForState('completed');
      await worker?.close();

      const writer = new FakeWriter();
      startWorker(writer);
      await expect(
        requeueWeeklySummary(queue, RUN_ID, FAST_RETRIES),
      ).resolves.toBe('added');
      await vi.waitFor(
        () => {
          expect(writer.scores()).toEqual([0.7]);
        },
        { timeout: 10_000, interval: 50 },
      );
      await waitForState('completed');
      expect(await storedSummaries()).toHaveLength(3);
    });

    it('writes the summaries of a queued run', async () => {
      const writer = new FakeWriter();
      startWorker(writer);

      await enqueueWeeklySummary(queue, RUN_ID, FAST_RETRIES);
      await waitForState('completed');

      expect(writer.scores()).toEqual([0.9, 0.7, 0.5]);
      expect(await storedSummaries()).toHaveLength(3);
    });

    it('runs the job again after a failed call, without calling twice for a stored summary', async () => {
      const writer = new FakeWriter((input, call) =>
        call === 2 ? new Error('Overloaded.') : valid(input),
      );
      startWorker(writer);

      await enqueueWeeklySummary(queue, RUN_ID, FAST_RETRIES);
      await waitForState('completed');

      // Attempt 1: 0.9 stored, 0.7 fails. Attempt 2: 0.7 and 0.5.
      expect(writer.scores()).toEqual([0.9, 0.7, 0.7, 0.5]);
      expect((await queue.getJob(RUN_ID))?.attemptsMade).toBe(2);
      expect(await storedSummaries()).toHaveLength(3);
    });
  });
});
