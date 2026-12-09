import {
  type FieldError,
  RequestValidationException,
} from '../common/problem-details.filter.js';
import {
  type LearningEvent,
  MAX_EVENTS_PER_REQUEST,
} from './learning-event.js';
import { checkLearningEvent } from './learning-event-contract.js';

const EVENTS_MESSAGE = `events must be an array of 1 to ${String(MAX_EVENTS_PER_REQUEST)} learning events`;

/**
 * Reads the body of POST /learning-events: `{ "events": [...] }` with 1 to
 * MAX_EVENTS_PER_REQUEST events, each valid under the contract. Throws a
 * RequestValidationException whose fields name the event by index, such as
 * `events.2.occurredAt`.
 */
export function parseIngestRequest(body: unknown): LearningEvent[] {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestValidationException([
      { field: 'body', messages: ['the body must be a JSON object'] },
    ]);
  }

  const unknownFields: FieldError[] = Object.keys(body)
    .filter((key) => key !== 'events')
    .map((key) => ({
      field: key,
      messages: [`property ${key} should not exist`],
    }));
  if (unknownFields.length > 0) {
    throw new RequestValidationException(unknownFields);
  }

  const { events } = body as { events?: unknown };
  if (
    !Array.isArray(events) ||
    events.length === 0 ||
    events.length > MAX_EVENTS_PER_REQUEST
  ) {
    throw new RequestValidationException([
      { field: 'events', messages: [EVENTS_MESSAGE] },
    ]);
  }

  const accepted: LearningEvent[] = [];
  const errors: FieldError[] = [];
  events.forEach((value: unknown, index) => {
    const result = checkLearningEvent(value);
    if (result.valid) {
      accepted.push(result.event);
      return;
    }
    for (const error of result.errors) {
      const field = [`events.${String(index)}`, error.field]
        .filter((part) => part !== '')
        .join('.');
      errors.push({ field, messages: error.messages });
    }
  });
  if (errors.length > 0) {
    throw new RequestValidationException(errors);
  }
  return accepted;
}
