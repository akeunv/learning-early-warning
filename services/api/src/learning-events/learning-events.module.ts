import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import {
  DEFAULT_QUEUE_PREFIX,
  LEARNING_EVENT_QUEUE,
  type LearningEventQueue,
  openLearningEventQueue,
  QUEUE_PREFIX,
} from './learning-event-queue.js';
import { LearningEventsController } from './learning-events.controller.js';

/** POST /learning-events and the producer side of the learning event queue. */
@Module({
  controllers: [LearningEventsController],
  providers: [
    { provide: QUEUE_PREFIX, useValue: DEFAULT_QUEUE_PREFIX },
    {
      provide: LEARNING_EVENT_QUEUE,
      inject: [APP_CONFIG, QUEUE_PREFIX],
      useFactory: (config: AppConfig, prefix: string) =>
        openLearningEventQueue(config.redisUrl, prefix),
    },
  ],
  exports: [LEARNING_EVENT_QUEUE],
})
export class LearningEventsModule implements OnApplicationShutdown {
  constructor(
    @Inject(LEARNING_EVENT_QUEUE) private readonly queue: LearningEventQueue,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}
