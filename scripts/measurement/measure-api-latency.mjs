// Measures how long a tutor waits for the at-risk learner list: HTTP, NestJS,
// the query and the JSON response together (docs/measurements/at-risk-query.md).
// Sends the same request one at a time and prints the 50th and 95th
// percentiles. This is not a load test: one request is in flight at a time.
//
// Purpose:    compare the API latency before and after the tuning index.
// Parameters: API_URL (default http://127.0.0.1:3100), COURSE_RUN_ID (default:
//             the middle course run that GET /course-runs lists), REQUESTS
//             (default 100), WARM_UP_REQUESTS (default 5).
// Example:    API_URL=http://127.0.0.1:3100 node scripts/measurement/measure-api-latency.mjs
import { performance } from 'node:perf_hooks';

const apiUrl = process.env.API_URL ?? 'http://127.0.0.1:3100';
const requests = Number(process.env.REQUESTS ?? 100);
const warmUpRequests = Number(process.env.WARM_UP_REQUESTS ?? 5);

async function middleCourseRunId() {
  const response = await fetch(`${apiUrl}/course-runs`);
  if (!response.ok) {
    throw new Error(`GET /course-runs answered ${response.status}.`);
  }
  const courseRuns = (await response.json()).sort((a, b) =>
    a.code.localeCompare(b.code),
  );
  return courseRuns[Math.floor(courseRuns.length / 2)].id;
}

// The value below which the given share of the samples fall (nearest rank).
function percentile(sortedValues, share) {
  const rank = Math.ceil(share * sortedValues.length);
  return sortedValues[Math.max(rank - 1, 0)];
}

const courseRunId = process.env.COURSE_RUN_ID ?? (await middleCourseRunId());
const url = `${apiUrl}/course-runs/${courseRunId}/at-risk-learners?minRiskScore=0.5&limit=50`;

async function timedRequest() {
  const start = performance.now();
  const response = await fetch(url);
  const body = await response.json();
  const elapsedMs = performance.now() - start;
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}.`);
  }
  return { elapsedMs, learnerCount: body.learners.length };
}

for (let request = 0; request < warmUpRequests; request += 1) {
  await timedRequest();
}
const samples = [];
let learnerCount = 0;
for (let request = 0; request < requests; request += 1) {
  const result = await timedRequest();
  samples.push(result.elapsedMs);
  learnerCount = result.learnerCount;
}
samples.sort((a, b) => a - b);
console.log(
  `${requests} requests after ${warmUpRequests} warm-up requests, ` +
    `${learnerCount} learners each, course run ${courseRunId}: ` +
    `p50 ${percentile(samples, 0.5).toFixed(1)} ms, ` +
    `p95 ${percentile(samples, 0.95).toFixed(1)} ms, ` +
    `max ${samples.at(-1).toFixed(1)} ms.`,
);
