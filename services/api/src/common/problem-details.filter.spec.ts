import {
  type ArgumentsHost,
  BadRequestException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ProblemDetailsFilter,
  RequestValidationException,
} from './problem-details.filter.js';

function createHost(path: string) {
  const response = {
    status: vi.fn().mockReturnThis(),
    type: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ originalUrl: path }),
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  return { host, response };
}

describe('ProblemDetailsFilter', () => {
  const filter = new ProblemDetailsFilter();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes an HTTP exception as application/problem+json', () => {
    const { host, response } = createHost('/learners/1/enrollments');

    filter.catch(new NotFoundException('Learner 1 was not found.'), host);

    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.type).toHaveBeenCalledWith('application/problem+json');
    expect(response.json).toHaveBeenCalledWith({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      detail: 'Learner 1 was not found.',
      instance: '/learners/1/enrollments',
    });
  });

  it('adds the field errors of a validation failure', () => {
    const { host, response } = createHost('/learners/1/submissions');
    const errors = [{ field: 'assessmentId', messages: ['must be a UUID'] }];

    filter.catch(new RequestValidationException(errors), host);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail: 'The request is not valid.',
      instance: '/learners/1/submissions',
      errors,
    });
  });

  it('joins the messages of a built-in exception that has several', () => {
    const { host, response } = createHost('/x');

    filter.catch(new BadRequestException(['first', 'second']), host);

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ status: 400, detail: 'first; second' }),
    );
  });

  it('does not log expected client and availability errors', () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {
      /* silence */
    });
    const { host } = createHost('/health/ready');

    filter.catch(new ServiceUnavailableException('Database down.'), host);

    expect(log).not.toHaveBeenCalled();
  });

  it('hides the message of an unexpected error and logs it', () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {
      /* silence */
    });
    const { host, response } = createHost('/course-runs');

    filter.catch(new Error('connection string had a password'), host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      detail: 'An unexpected error occurred.',
      instance: '/course-runs',
    });
    expect(log).toHaveBeenCalledOnce();
  });
});
