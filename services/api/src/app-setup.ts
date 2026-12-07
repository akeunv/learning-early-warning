import { type INestApplication, ValidationPipe } from '@nestjs/common';
import {
  ProblemDetailsFilter,
  RequestValidationException,
} from './common/problem-details.filter.js';

/** Request handling shared by main.ts and the e2e tests. */
export function configureApp(app: INestApplication): void {
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) =>
        RequestValidationException.fromValidationErrors(errors),
    }),
  );
  app.useGlobalFilters(new ProblemDetailsFilter());
}
