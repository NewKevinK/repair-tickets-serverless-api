export interface AppErrorOptions {
  code?: string;
  details?: unknown;
}

export interface AppErrorJson {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export abstract class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  protected constructor(message: string, statusCode: number, code: string, details?: unknown) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  toJSON(): AppErrorJson {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

export class BadRequestError extends AppError {
  constructor(message: string, options?: AppErrorOptions) {
    super(message, 400, options?.code ?? 'BAD_REQUEST', options?.details);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string, options?: AppErrorOptions) {
    super(message, 404, options?.code ?? 'NOT_FOUND', options?.details);
  }
}

export class ConflictError extends AppError {
  constructor(message: string, options?: AppErrorOptions) {
    super(message, 409, options?.code ?? 'CONFLICT', options?.details);
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
