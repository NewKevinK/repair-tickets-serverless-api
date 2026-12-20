export type LogLevel = 'info' | 'warn' | 'error';

export type LogContext = {
  correlationId?: string;
  ticketId?: string;
  action?: string;
  durationMs?: number;
  [key: string]: unknown;
};

export interface Logger {
  info(message: string, ctx?: LogContext): void;
  warn(message: string, ctx?: LogContext): void;
  error(message: string, ctx?: LogContext): void;
}

function serializeError(value: unknown): Record<string, unknown> {
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }

  return { name: 'UnknownError', message: String(value) };
}

export function createLogger(
  baseContext: LogContext = {},
  write: (line: string) => void = (line) => console.log(line),
): Logger {
  const emit = (level: LogLevel, message: string, ctx: LogContext = {}): void => {
    const { error: rawError, ...rest } = { ...baseContext, ...ctx };
    const payload = rawError instanceof Error ? serializeError(rawError) : rawError;

    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      message,
      ...rest,
      ...(rawError !== undefined ? { error: payload } : {}),
    });

    write(line);
  };

  return {
    info: (message, ctx) => emit('info', message, ctx),
    warn: (message, ctx) => emit('warn', message, ctx),
    error: (message, ctx) => emit('error', message, ctx),
  };
}
