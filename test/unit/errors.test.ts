import {
  AppError,
  BadRequestError,
  ConflictError,
  NotFoundError,
  isAppError,
} from '../../src/domain/errors';

describe('domain errors', () => {
  it('exposes statusCode, exact name and the full instanceof chain per subclass', () => {
    const badRequest = new BadRequestError('missing field');
    const notFound = new NotFoundError('ticket not found');
    const conflict = new ConflictError('invalid transition');

    expect(badRequest.statusCode).toBe(400);
    expect(badRequest.name).toBe('BadRequestError');
    expect(badRequest).toBeInstanceOf(Error);
    expect(badRequest).toBeInstanceOf(AppError);
    expect(badRequest).toBeInstanceOf(BadRequestError);

    expect(notFound.statusCode).toBe(404);
    expect(notFound.name).toBe('NotFoundError');
    expect(notFound).toBeInstanceOf(Error);
    expect(notFound).toBeInstanceOf(AppError);
    expect(notFound).toBeInstanceOf(NotFoundError);

    expect(conflict.statusCode).toBe(409);
    expect(conflict.name).toBe('ConflictError');
    expect(conflict).toBeInstanceOf(Error);
    expect(conflict).toBeInstanceOf(AppError);
    expect(conflict).toBeInstanceOf(ConflictError);
  });

  it('allows overriding code and passing optional details', () => {
    const transition = new ConflictError('invalid status transition', {
      code: 'INVALID_STATUS_TRANSITION',
      details: { from: 'READY', to: 'DELIVERED' },
    });

    expect(transition.code).toBe('INVALID_STATUS_TRANSITION');
    expect(transition.statusCode).toBe(409);
    expect(transition.details).toEqual({ from: 'READY', to: 'DELIVERED' });

    const concurrent = new ConflictError('concurrent update', {
      code: 'CONCURRENT_UPDATE',
    });

    expect(concurrent.code).toBe('CONCURRENT_UPDATE');
    expect(concurrent.details).toBeUndefined();
  });

  it('omits details in toJSON when absent and includes them when present', () => {
    const plain = new NotFoundError('ticket UF-1234 not found');

    expect(plain.toJSON()).toEqual({
      error: { code: 'NOT_FOUND', message: 'ticket UF-1234 not found' },
    });
    expect('details' in plain.toJSON().error).toBe(false);

    const withDetails = new BadRequestError('invalid payload', {
      details: { field: 'deviceModel' },
    });

    expect(withDetails.toJSON()).toEqual({
      error: {
        code: 'BAD_REQUEST',
        message: 'invalid payload',
        details: { field: 'deviceModel' },
      },
    });
  });

  it('isAppError recognizes AppError subclasses and rejects everything else', () => {
    expect(isAppError(new BadRequestError('x'))).toBe(true);
    expect(isAppError(new NotFoundError('x'))).toBe(true);
    expect(isAppError(new ConflictError('x'))).toBe(true);

    expect(isAppError(new Error('generic'))).toBe(false);
    expect(isAppError('plain string')).toBe(false);
    expect(isAppError(null)).toBe(false);
    expect(isAppError(undefined)).toBe(false);
  });
});
