import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SQSClient } from '@aws-sdk/client-sqs';
import { docClient, sqsClient } from '../../src/lib/aws-clients';
import { createLogger } from '../../src/lib/logger';

function collectLines(): { lines: string[]; write: (line: string) => void } {
  const lines: string[] = [];
  return { lines, write: (line: string) => lines.push(line) };
}

function parseEntries(lines: string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function entryAt(entries: Record<string, unknown>[], index: number): Record<string, unknown> {
  const entry = entries[index];
  if (entry === undefined) {
    throw new Error(`Expected emitted entry at index ${index}`);
  }
  return entry;
}

describe('createLogger', () => {
  it('emits single-line JSON with ISO timestamp, level, message and inherited correlationId', () => {
    const { lines, write } = collectLines();
    const logger = createLogger({ correlationId: 'corr-1' }, write);

    logger.info('ticket created', { ticketId: 't-1' });
    logger.warn('slow query', { durationMs: 120 });
    logger.error('boom', { action: 'create_ticket' });

    expect(lines).toHaveLength(3);

    const entries = parseEntries(lines);
    const infoLine = entryAt(entries, 0);
    const warnLine = entryAt(entries, 1);
    const errorLine = entryAt(entries, 2);

    expect(infoLine['level']).toBe('info');
    expect(infoLine['message']).toBe('ticket created');
    expect(infoLine['correlationId']).toBe('corr-1');
    expect(infoLine['ticketId']).toBe('t-1');
    expect(new Date(infoLine['timestamp'] as string).toISOString()).toBe(infoLine['timestamp']);

    expect(warnLine['level']).toBe('warn');
    expect(warnLine['message']).toBe('slow query');
    expect(warnLine['correlationId']).toBe('corr-1');
    expect(warnLine['durationMs']).toBe(120);

    expect(errorLine['level']).toBe('error');
    expect(errorLine['message']).toBe('boom');
    expect(errorLine['correlationId']).toBe('corr-1');
    expect(errorLine['action']).toBe('create_ticket');
  });

  it('lets per-call context override and extend baseContext without mutating it', () => {
    const { lines, write } = collectLines();
    const baseContext = { correlationId: 'corr-2', action: 'base_action' };
    const logger = createLogger(baseContext, write);

    logger.info('first', { action: 'call_action', ticketId: 't-9' });
    logger.info('second');

    expect(baseContext).toEqual({ correlationId: 'corr-2', action: 'base_action' });

    const entries = parseEntries(lines);
    const first = entryAt(entries, 0);
    const second = entryAt(entries, 1);
    expect(first['action']).toBe('call_action');
    expect(first['ticketId']).toBe('t-9');
    expect(second['action']).toBe('base_action');
    expect(second['ticketId']).toBeUndefined();
  });

  it('serializes an Error passed in ctx.error with name and message, never the stack', () => {
    const { lines, write } = collectLines();
    const logger = createLogger({}, write);
    const failure = new Error('ddb exploded');
    failure.name = 'ProvisionedThroughputExceededException';

    logger.info('handled', { error: failure });
    logger.error('fatal', { error: failure });

    const entries = parseEntries(lines);
    const infoEntry = entryAt(entries, 0);
    const errorEntry = entryAt(entries, 1);

    expect(infoEntry['error']).toEqual({
      name: 'ProvisionedThroughputExceededException',
      message: 'ddb exploded',
    });
    expect(errorEntry['error']).toEqual({
      name: 'ProvisionedThroughputExceededException',
      message: 'ddb exploded',
    });
    expect(JSON.stringify(infoEntry)).not.toContain('stack');
    expect(JSON.stringify(errorEntry)).not.toContain('stack');
  });
});

describe('aws-clients module-level singletons', () => {
  it('exports docClient and sqsClient as instances without env vars at import time', () => {
    expect(process.env['TICKETS_TABLE_NAME']).toBeUndefined();
    expect(process.env['TICKET_EVENTS_QUEUE_URL']).toBeUndefined();

    expect(docClient).toBeInstanceOf(DynamoDBDocumentClient);
    expect(sqsClient).toBeInstanceOf(SQSClient);
  });
});
