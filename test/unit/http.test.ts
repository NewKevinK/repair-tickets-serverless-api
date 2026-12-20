import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { NotFoundError } from '../../src/domain';
import {
  decodeCursor,
  encodeCursor,
  errorResponse,
  getCorrelationId,
  jsonResponse,
  parseJsonBody,
} from '../../src/lib/http';

function makeEvent(
  headers?: Record<string, string | undefined>,
  requestId = 'req-abc-123',
): APIGatewayProxyEventV2 {
  return {
    headers,
    requestContext: { requestId },
  } as unknown as APIGatewayProxyEventV2;
}

describe('getCorrelationId', () => {
  it('prioritizes the x-correlation-id header case-insensitively and falls back to requestId', () => {
    expect(getCorrelationId(makeEvent({ 'X-Correlation-Id': '  corr-1  ' }))).toBe('corr-1');
    expect(getCorrelationId(makeEvent({ 'x-correlation-id': 'corr-2' }))).toBe('corr-2');
    expect(getCorrelationId(makeEvent({}))).toBe('req-abc-123');
    expect(getCorrelationId(makeEvent({ 'x-correlation-id': '   ' }))).toBe('req-abc-123');
    expect(getCorrelationId(makeEvent(undefined))).toBe('req-abc-123');
  });
});

describe('parseJsonBody', () => {
  it('parses valid JSON and rejects missing, empty or malformed bodies with INVALID_JSON', () => {
    expect(parseJsonBody('{"a":1}')).toEqual({ a: 1 });

    expect(() => parseJsonBody(undefined)).toThrow('Request body is required');
    expect(() => parseJsonBody('')).toThrow('Request body is required');
    expect(() => parseJsonBody('   ')).toThrow('Request body is required');
    expect(() => parseJsonBody('{oops')).toThrow(/not valid JSON/);

    for (const raw of [undefined, '', '{oops']) {
      let thrown: unknown;
      try {
        parseJsonBody(raw);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as { code?: string }).code).toBe('INVALID_JSON');
    }
  });
});

describe('jsonResponse / errorResponse', () => {
  it('jsonResponse returns JSON body with content-type and correlation headers', () => {
    const response = jsonResponse(201, { ok: true }, 'corr-9');

    expect(response.statusCode).toBe(201);
    expect(response.headers).toEqual({
      'content-type': 'application/json',
      'x-correlation-id': 'corr-9',
    });
    expect(JSON.parse(response.body ?? '')).toEqual({ ok: true });
  });

  it('errorResponse maps AppError to statusCode/toJSON and hides unknown error details behind 500', () => {
    const notFound = new NotFoundError('Ticket not found', { code: 'TICKET_NOT_FOUND' });
    const mapped = errorResponse(notFound, 'corr-3');

    expect(mapped.statusCode).toBe(404);
    expect(JSON.parse(mapped.body ?? '')).toEqual(notFound.toJSON());
    expect(mapped.headers?.['x-correlation-id']).toBe('corr-3');

    const leaked = errorResponse(new Error('secret internal ddb detail'), 'corr-4');
    expect(leaked.statusCode).toBe(500);
    const body = JSON.parse(leaked.body ?? '') as { error: { code: string; message: string } };
    expect(body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'Internal server error' });
    expect(leaked.body).not.toContain('secret internal ddb detail');
  });
});

describe('encodeCursor / decodeCursor', () => {
  it('round-trips keys exactly and rejects corrupt tokens, arrays and primitives', () => {
    const key = { PK: 'TICKET#t-1', SK: 'EVENT#2026-12-20#e-1' };
    const token = encodeCursor(key);

    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(token)).toEqual(key);
    expect(Buffer.from(token, 'base64url').toString('utf-8')).toBe(JSON.stringify(key));

    const rejected = [
      Buffer.from('not json at all', 'utf-8').toString('base64url'),
      Buffer.from('[1,2,3]', 'utf-8').toString('base64url'),
      Buffer.from('42', 'utf-8').toString('base64url'),
      Buffer.from('"plain"', 'utf-8').toString('base64url'),
      Buffer.from('null', 'utf-8').toString('base64url'),
      '',
    ];

    for (const bad of rejected) {
      let thrown: unknown;
      try {
        decodeCursor(bad);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as { code?: string }).code).toBe('INVALID_NEXT_TOKEN');
    }
  });
});
