import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { BadRequestError, isAppError } from '../domain';

const CORRELATION_HEADER = 'x-correlation-id';

export function getCorrelationId(event: APIGatewayProxyEventV2): string {
  const headers = event.headers ?? {};
  const match = Object.entries(headers).find(([name]) => name.toLowerCase() === CORRELATION_HEADER);
  const value = match?.[1]?.trim();

  return value ? value : event.requestContext.requestId;
}

export function parseJsonBody(rawBody: string | undefined): unknown {
  if (rawBody === undefined || rawBody.trim() === '') {
    throw new BadRequestError('Request body is required', { code: 'INVALID_JSON' });
  }

  try {
    return JSON.parse(rawBody);
  } catch {
    throw new BadRequestError('Request body is not valid JSON', { code: 'INVALID_JSON' });
  }
}

export function jsonResponse(
  statusCode: number,
  body: unknown,
  correlationId: string,
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId,
    },
    body: JSON.stringify(body),
  };
}

export function errorResponse(
  error: unknown,
  correlationId: string,
): APIGatewayProxyStructuredResultV2 {
  if (isAppError(error)) {
    return jsonResponse(error.statusCode, error.toJSON(), correlationId);
  }

  return jsonResponse(
    500,
    { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } },
    correlationId,
  );
}

export function encodeCursor(key: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(key), 'utf-8').toString('base64url');
}

export function decodeCursor(token: string): Record<string, unknown> {
  let decoded: unknown;

  try {
    decoded = JSON.parse(Buffer.from(token, 'base64url').toString('utf-8'));
  } catch {
    throw new BadRequestError('Invalid pagination token', { code: 'INVALID_NEXT_TOKEN' });
  }

  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
    throw new BadRequestError('Invalid pagination token', { code: 'INVALID_NEXT_TOKEN' });
  }

  return decoded as Record<string, unknown>;
}
