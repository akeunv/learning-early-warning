// k6 load test of the learning event ingestion path, POST /learning-events
// (docs/measurements/learning-event-ingestion.md). Sends requests at a fixed
// rate, each with a batch of synthetic material_viewed events with new event
// IDs, and checks that the API accepts every request with 202.
//
// Purpose:    measure how many events a second the API accepts, and how long
//             a request takes, while the worker stores them from the queue.
// Parameters: (k6 -e) API_URL (default http://measurement-api:3000),
//             REQUEST_RATE (requests a second, default 100),
//             EVENTS_PER_REQUEST (default 10, at most 100), DURATION
//             (default 30s).
// Example:    docker run --rm --network "$(basename "$PWD")_default" -v "$PWD/scripts:/scripts:ro" \
//               grafana/k6:2.4.0 run /scripts/measurement/learning-event-load.js
import http from 'k6/http';
import { check } from 'k6';

const apiUrl = __ENV.API_URL || 'http://measurement-api:3000';
const requestRate = Number(__ENV.REQUEST_RATE || 100);
const eventsPerRequest = Number(__ENV.EVENTS_PER_REQUEST || 10);
const duration = __ENV.DURATION || '30s';

// Synthetic IDs: the ingestion path checks the format only, and the
// measurement worker stores the events in the measurement database.
const LEARNER_ID = '30000000-0000-4000-8000-000000000001';
const MATERIAL_ID = '40000000-0000-4000-8000-000000000001';

export const options = {
  scenarios: {
    ingest: {
      executor: 'constant-arrival-rate',
      rate: requestRate,
      timeUnit: '1s',
      duration,
      preAllocatedVUs: 50,
      maxVUs: 500,
    },
  },
  summaryTrendStats: ['med', 'p(95)', 'max'],
  thresholds: {
    checks: ['rate==1'],
  },
};

function syntheticEvent() {
  return {
    eventId: crypto.randomUUID(),
    eventType: 'material_viewed',
    learnerId: LEARNER_ID,
    materialId: MATERIAL_ID,
    occurredAt: new Date().toISOString(),
    schemaVersion: 1,
  };
}

export default function () {
  const events = Array.from({ length: eventsPerRequest }, syntheticEvent);
  const response = http.post(
    `${apiUrl}/learning-events`,
    JSON.stringify({ events }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  check(response, { 'accepted with 202': (r) => r.status === 202 });
}
