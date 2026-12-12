// Watches the learning event queue during the ingestion load test
// (docs/measurements/learning-event-ingestion.md): every second it reads the
// number of waiting, active, completed and failed jobs, and at the end prints
// the largest backlog, how long the queue took to empty and how many events
// the worker stored per second.
//
// Purpose:    show how the queue absorbs a burst that the worker stores later.
// Parameters: REDIS_URL (default: the local compose Redis, password from
//             REDIS_PASSWORD or .env), IDLE_SECONDS (default 5: stop after the
//             queue has been empty this long once jobs were seen),
//             TIMEOUT_SECONDS (default 600).
// Example:    node scripts/measurement/watch-learning-event-queue.mjs
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { Queue } from 'bullmq';

// The queue name and prefix of services/api/src/learning-events.
const QUEUE_NAME = 'learning-events';
const QUEUE_PREFIX = 'learning-early-warning';
const idleSeconds = Number(process.env.IDLE_SECONDS ?? 5);
const timeoutSeconds = Number(process.env.TIMEOUT_SECONDS ?? 600);

async function redisUrl() {
  if (process.env.REDIS_URL) {
    return process.env.REDIS_URL;
  }
  let password = process.env.REDIS_PASSWORD;
  if (!password) {
    const environment = await readFile('.env', 'utf8');
    password = /^REDIS_PASSWORD=(.*)$/m.exec(environment)?.[1];
  }
  if (!password) {
    throw new Error('Set REDIS_PASSWORD or REDIS_URL.');
  }
  return `redis://:${password}@127.0.0.1:6379`;
}

const queue = new Queue(QUEUE_NAME, {
  connection: { url: await redisUrl() },
  prefix: QUEUE_PREFIX,
});
try {
  const start = await queue.getJobCounts('completed', 'failed');
  console.log('second,waiting,active,completed,failed');
  // The queue is busy in a second when jobs wait or run, or when jobs
  // finished since the previous second.
  let firstBusySecond;
  let lastBusySecond;
  let previousDone = 0;
  let largestBacklog = 0;
  // Jobs stored while others were waiting: the worker's own pace.
  let backlogStart;
  let backlogEnd;
  for (let second = 0; second <= timeoutSeconds; second += 1) {
    const counts = await queue.getJobCounts(
      'wait',
      'active',
      'completed',
      'failed',
    );
    const completed = counts.completed - start.completed;
    const failed = counts.failed - start.failed;
    console.log(
      `${second},${counts.wait},${counts.active},${completed},${failed}`,
    );
    largestBacklog = Math.max(largestBacklog, counts.wait);
    if (counts.wait > 0) {
      backlogStart ??= { second, completed };
      backlogEnd = { second, completed };
    }
    const done = completed + failed;
    if (counts.wait + counts.active > 0 || done > previousDone) {
      firstBusySecond ??= second;
      lastBusySecond = second;
    }
    previousDone = done;
    if (
      lastBusySecond !== undefined &&
      second - lastBusySecond >= idleSeconds
    ) {
      const busySeconds = lastBusySecond - firstBusySecond + 1;
      console.log(
        `Largest backlog ${largestBacklog} waiting jobs; ${completed} stored and ` +
          `${failed} failed in about ${busySeconds} s from the first job until ` +
          'the queue was empty.',
      );
      if (backlogStart && backlogEnd.second > backlogStart.second) {
        const pace =
          (backlogEnd.completed - backlogStart.completed) /
          (backlogEnd.second - backlogStart.second);
        console.log(
          `While jobs were waiting, the worker stored ${pace.toFixed(0)} jobs/s.`,
        );
      }
      break;
    }
    await sleep(1000);
  }
} finally {
  await queue.close();
}
