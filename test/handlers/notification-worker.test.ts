import { mockClient } from 'aws-sdk-client-mock';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { SQSEvent } from 'aws-lambda';
import { buildNotificationWorkerHandler } from '../../src/handlers/notification-worker';

const ddbMock = mockClient(DynamoDBDocumentClient);

const TABLE_NAME = 'TicketsTable';
const CREATED_EVENT_ID = '11111111-1111-4111-8111-111111111111';
const CHANGED_EVENT_ID = '22222222-2222-4222-8222-222222222222';
const DUPLICATE_EVENT_ID = '33333333-3333-4333-8333-333333333333';
const TICKET_ID = '550e8400-e29b-41d4-a716-446655440000';
const OTHER_TICKET_ID = '660e8400-e29b-41d4-a716-446655440001';

const createdPayload = {
  eventId: CREATED_EVENT_ID,
  eventType: 'TicketCreated',
  ticketId: TICKET_ID,
  ticketCode: 'UF-8K2P',
  deviceModel: 'iPhone 15',
  status: 'RECEIVED',
  occurredAt: '2026-12-20T10:00:00.000Z',
  correlationId: 'corr-1',
};

const statusChangedPayload = {
  eventId: CHANGED_EVENT_ID,
  eventType: 'TicketStatusChanged',
  ticketId: TICKET_ID,
  ticketCode: 'UF-8K2P',
  fromStatus: 'RECEIVED',
  toStatus: 'IN_DIAGNOSIS',
  occurredAt: '2026-12-20T11:00:00.000Z',
  correlationId: 'corr-2',
};

const duplicatePayload = {
  ...createdPayload,
  eventId: DUPLICATE_EVENT_ID,
  correlationId: 'corr-3',
};

const NOTIFICATION_TTL_SECONDS = 30 * 86_400;

function makeSQSEvent(bodies: string[]): SQSEvent {
  return {
    Records: bodies.map((body, index) => ({ messageId: `msg-${index}`, body })),
  } as unknown as SQSEvent;
}

function conditionalFailure(): ConditionalCheckFailedException {
  return new ConditionalCheckFailedException({
    message: 'The conditional request failed',
    $metadata: { httpStatusCode: 400, requestId: 'test-request-id' },
  });
}

let logSpy: jest.SpyInstance;

beforeEach(() => {
  ddbMock.reset();
  process.env['TICKETS_TABLE_NAME'] = TABLE_NAME;
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  logSpy.mockRestore();
  delete process.env['TICKETS_TABLE_NAME'];
});

afterAll(() => {
  ddbMock.restore();
});

describe('notification-worker handler', () => {
  it('records valid TicketCreated and TicketStatusChanged events with a conditional Put (+30d ttl) and reports no failures', async () => {
    ddbMock.on(PutCommand).resolves({});

    const handler = buildNotificationWorkerHandler();
    const response = await handler(
      makeSQSEvent([JSON.stringify(createdPayload), JSON.stringify(statusChangedPayload)]),
    );

    expect(response.batchItemFailures).toEqual([]);

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(2);

    const firstInput = calls[0]?.args[0].input;
    expect(firstInput?.TableName).toBe(TABLE_NAME);
    expect(firstInput?.ConditionExpression).toBe('attribute_not_exists(PK)');
    const firstItem = firstInput?.Item as Record<string, unknown>;
    expect(firstItem['PK']).toBe(`TICKET#${TICKET_ID}`);
    expect(firstItem['SK']).toBe(`NOTIF#${CREATED_EVENT_ID}`);
    expect(firstItem['eventType']).toBe('TicketCreated');
    const expectedTtl = Math.floor(Date.now() / 1000) + NOTIFICATION_TTL_SECONDS;
    expect(Math.abs((firstItem['ttl'] as number) - expectedTtl)).toBeLessThanOrEqual(5);

    const secondItem = calls[1]?.args[0].input?.Item as Record<string, unknown>;
    expect(secondItem['SK']).toBe(`NOTIF#${CHANGED_EVENT_ID}`);
    expect(secondItem['eventType']).toBe('TicketStatusChanged');
  });

  it('skips duplicates idempotently on ConditionalCheckFailedException and reports no failures', async () => {
    ddbMock.on(PutCommand).rejects(conditionalFailure());

    const handler = buildNotificationWorkerHandler();
    const response = await handler(makeSQSEvent([JSON.stringify(duplicatePayload)]));

    expect(response.batchItemFailures).toEqual([]);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(1);
  });

  it('reports only the invalid items of a mixed batch (valid, duplicate, corrupt JSON, Zod-invalid)', async () => {
    ddbMock.on(PutCommand).callsFake((input: unknown) => {
      const item = (input as { Item: { SK: string } }).Item;
      if (item.SK === `NOTIF#${DUPLICATE_EVENT_ID}`) {
        throw conditionalFailure();
      }
      return {};
    });

    const zodInvalid = {
      ...createdPayload,
      eventId: '44444444-4444-4444-8444-444444444444',
      extraField: true,
    };

    const handler = buildNotificationWorkerHandler();
    const response = await handler(
      makeSQSEvent([
        JSON.stringify(createdPayload),
        JSON.stringify(duplicatePayload),
        '{corrupt json',
        JSON.stringify(zodInvalid),
      ]),
    );

    expect(response.batchItemFailures).toEqual([
      { itemIdentifier: 'msg-2' },
      { itemIdentifier: 'msg-3' },
    ]);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(2);
  });

  it('adds only the transiently failing messageId to batchItemFailures without aborting the batch', async () => {
    const failingEvent = {
      ...createdPayload,
      eventId: DUPLICATE_EVENT_ID,
      ticketId: OTHER_TICKET_ID,
    };
    ddbMock.on(PutCommand).callsFake((input: unknown) => {
      const item = (input as { Item: { PK: string } }).Item;
      if (item.PK === `TICKET#${OTHER_TICKET_ID}`) {
        throw new Error('ddb throttled');
      }
      return {};
    });

    const handler = buildNotificationWorkerHandler();
    const response = await handler(
      makeSQSEvent([
        JSON.stringify(createdPayload),
        JSON.stringify(failingEvent),
        JSON.stringify(statusChangedPayload),
      ]),
    );

    expect(response.batchItemFailures).toEqual([{ itemIdentifier: 'msg-1' }]);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(3);
  });
});
