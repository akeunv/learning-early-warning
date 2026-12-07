import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  type ValidationError,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { STATUS_CODES } from 'node:http';

/** One invalid request field and what is wrong with it. */
export interface FieldError {
  field: string;
  messages: string[];
}

/** Problem details for HTTP APIs (RFC 9457). */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  errors?: FieldError[];
}

/** A request body or query that failed validation, with an entry per field. */
export class RequestValidationException extends BadRequestException {
  constructor(readonly fieldErrors: FieldError[]) {
    super('The request is not valid.');
  }

  /** Used as the ValidationPipe exception factory. */
  static fromValidationErrors(
    errors: ValidationError[],
  ): RequestValidationException {
    return new RequestValidationException(flatten(errors, ''));
  }
}

function flatten(errors: ValidationError[], prefix: string): FieldError[] {
  return errors.flatMap((error) => {
    const field = `${prefix}${error.property}`;
    const own = error.constraints
      ? [{ field, messages: Object.values(error.constraints) }]
      : [];
    return [...own, ...flatten(error.children ?? [], `${field}.`)];
  });
}

const UNEXPECTED_ERROR_DETAIL = 'An unexpected error occurred.';

/**
 * Writes every error as `application/problem+json`. Unexpected errors keep
 * their message out of the response and go to the log instead.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const problem = this.toProblem(exception, request.originalUrl);
    response
      .status(problem.status)
      .type('application/problem+json')
      .json(problem);
  }

  private toProblem(exception: unknown, instance: string): ProblemDetails {
    if (!(exception instanceof HttpException)) {
      this.logger.error(
        `Unexpected error for ${instance}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
      return problem(
        HttpStatus.INTERNAL_SERVER_ERROR,
        UNEXPECTED_ERROR_DETAIL,
        instance,
      );
    }

    const status = exception.getStatus();
    const result = problem(status, detailOf(exception), instance);
    if (exception instanceof RequestValidationException) {
      result.errors = exception.fieldErrors;
    }
    return result;
  }
}

function problem(
  status: number,
  detail: string,
  instance: string,
): ProblemDetails {
  return {
    type: 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    detail,
    instance,
  };
}

/** Nest exceptions carry either a string or `{ message: string | string[] }`. */
function detailOf(exception: HttpException): string {
  const body = exception.getResponse();
  if (typeof body === 'string') {
    return body;
  }
  const message = (body as { message?: unknown }).message;
  if (Array.isArray(message)) {
    return message.map(String).join('; ');
  }
  return typeof message === 'string' ? message : exception.message;
}
