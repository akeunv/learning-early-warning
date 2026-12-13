import { RequestValidationException } from '../common/problem-details.filter.js';
import type { LearningEvent } from './learning-event.js';
import { parseIngestRequest } from './learning-event-request.js';

function event(index: number): LearningEvent {
  return {
    eventId: `6f1c2a4e-8d3b-4c5a-9e7f-${index.toString().padStart(12, '0')}`,
    eventType: 'material_viewed',
    learnerId: '30000000-0000-4000-8000-000000000001',
    materialId: '40000000-0000-4000-8000-000000000001',
    occurredAt: '2026-03-01T09:30:00Z',
    schemaVersion: 1,
  };
}

function fieldsOf(body: unknown): string[] {
  try {
    parseIngestRequest(body);
  } catch (error) {
    expect(error).toBeInstanceOf(RequestValidationException);
    return (error as RequestValidationException).fieldErrors.map(
      (fieldError) => fieldError.field,
    );
  }
  throw new Error('Expected the request to be rejected');
}

describe('parseIngestRequest', () => {
  it('returns the events of a valid request in order', () => {
    const events = [event(1), event(2)];
    expect(parseIngestRequest({ events })).toEqual(events);
  });

  it('accepts 100 events', () => {
    const events = Array.from({ length: 100 }, (_, index) => event(index));
    expect(parseIngestRequest({ events })).toHaveLength(100);
  });

  it.each([
    ['no events', { events: [] }],
    ['101 events', { events: Array.from({ length: 101 }, (_, i) => event(i)) }],
    ['events that is not an array', { events: event(1) }],
    ['no events property', {}],
  ])('rejects %s on the events field', (_case, body) => {
    expect(fieldsOf(body)).toEqual(['events']);
  });

  // Each value sits in a row of its own: it.each spreads a bare array into arguments.
  it.each([[null], ['events'], [[]]])('rejects the body %j', (body) => {
    expect(fieldsOf(body)).not.toHaveLength(0);
  });

  it('rejects a property next to events', () => {
    expect(fieldsOf({ events: [event(1)], source: 'app' })).toEqual(['source']);
  });

  it('names each invalid event by its index', () => {
    const body = {
      events: [
        event(1),
        { ...event(2), occurredAt: 'yesterday' },
        { ...event(3), eventId: 'event-3' },
      ],
    };
    expect(fieldsOf(body)).toEqual(['events.1.occurredAt', 'events.2.eventId']);
  });
});
