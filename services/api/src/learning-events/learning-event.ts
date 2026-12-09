/**
 * One learning event as contracts/learning-event/v1.schema.json defines it.
 * Only values that passed the contract check have this type.
 */
export interface LearningEvent {
  eventId: string;
  eventType: 'material_viewed';
  learnerId: string;
  materialId: string;
  occurredAt: string;
  schemaVersion: 1;
}

/** What the API puts on the queue for each event. */
export interface LearningEventJobData {
  event: LearningEvent;
  /** When the API accepted the event, as an ISO 8601 UTC string. */
  receivedAt: string;
}

export const LEARNING_EVENT_QUEUE_NAME = 'learning-events';

/** The most events that one POST /learning-events request may carry. */
export const MAX_EVENTS_PER_REQUEST = 100;
