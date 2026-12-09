import { type Collection, type Db, MongoServerError } from 'mongodb';
import type { LearningEventJobData } from './learning-event.js';

export const LEARNING_EVENT_COLLECTION = 'learning_events';

/** MongoDB error code of an insert whose _id is already stored. */
const DUPLICATE_KEY = 11000;

const LEAP_SECOND = /:60(\.\d+)?(?=Z|[+-]\d\d:?\d\d$)/i;

/**
 * Reads an RFC 3339 time that passed the contract. The contract allows a leap
 * second (23:59:60 UTC), which JavaScript cannot read and BSON would store as
 * 1970-01-01, so it becomes the last millisecond of the same minute.
 */
export function toDate(time: string): Date {
  const date = new Date(time);
  return Number.isNaN(date.getTime())
    ? new Date(time.replace(LEAP_SECOND, ':59.999'))
    : date;
}

/** A learning event in MongoDB. The event ID is the document ID. */
export interface StoredLearningEvent {
  _id: string;
  eventType: 'material_viewed';
  learnerId: string;
  materialId: string;
  occurredAt: Date;
  schemaVersion: 1;
  receivedAt: Date;
}

export type StoreResult = 'inserted' | 'duplicate';

/** Where the worker writes events; tests put a failing one in its place. */
export interface LearningEventSink {
  insert(data: LearningEventJobData): Promise<StoreResult>;
}

/**
 * The raw store of learning events. Documents are only inserted, never
 * changed, and an event ID that is already stored counts as done.
 */
export class LearningEventStore implements LearningEventSink {
  constructor(readonly collection: Collection<StoredLearningEvent>) {}

  /** Opens the collection and creates its index on `occurredAt`. */
  static async open(database: Db): Promise<LearningEventStore> {
    const collection = database.collection<StoredLearningEvent>(
      LEARNING_EVENT_COLLECTION,
    );
    // The nightly aggregation reads one day by occurredAt.
    await collection.createIndex({ occurredAt: 1 });
    return new LearningEventStore(collection);
  }

  async insert({
    event,
    receivedAt,
  }: LearningEventJobData): Promise<StoreResult> {
    try {
      await this.collection.insertOne({
        _id: event.eventId,
        eventType: event.eventType,
        learnerId: event.learnerId,
        materialId: event.materialId,
        occurredAt: toDate(event.occurredAt),
        schemaVersion: event.schemaVersion,
        receivedAt: new Date(receivedAt),
      });
      return 'inserted';
    } catch (error) {
      if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) {
        return 'duplicate';
      }
      throw error;
    }
  }
}
