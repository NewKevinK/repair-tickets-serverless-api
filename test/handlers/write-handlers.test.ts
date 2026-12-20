import { mockClient } from 'aws-sdk-client-mock';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { computeCreateTicketHash, createTicketSchema, parseOrThrow } from '../../src/domain';
import { buildCreateTicketHandler } from '../../src/handlers/create-ticket';
import { buildUpdateTicketStatusHandler } from '../../src/handlers/update-ticket-status';
import type { IdempotencyRecord, TicketRecord } from '../../src/repositories/types';

const ddbMock = mockClient(DynamoDBDocumentClient);
const sqsMock = mockClient(SQSClient);

const TABLE_NAME = 'TicketsTable';
const QUEUE_URL = 'https://sqs.us-east-1.amazonaws.com/1234567890123/ticket-events';
const TICKET_ID = '550e8400-e29b-41d4-a716-446655440000';

const validPayload = {
  deviceModel: 'iPhone 15',
  issueDescription: 'No enciende',
  customerName: 'Ana Pérez',
  customerContact: 'ana@example.com',
  idempotencyKey: 'req-key-0001',
};

const requestHash = computeCreateTicketHash(parseOrThrow(createTicketSchema, validPayload));

const ticketRecord: TicketRecord = {
  PK: `TICKET#${TICKET_ID}`,
  SK: 'METADATA',
  GSI1PK: 'STATUS#RECEIVED',
  GSI1SK: '2026-12-20T10:00:00.000Z#550e8400-e29b-41d4-a716-446655440000',
  ticketId: TICKET_ID,
  ticketCode: 'UF-8K2P',
  status: 'RECEIVED',
  deviceModel: 'iPhone 15',
  issueDescription: 'No enciende',
  customerName: 'Ana Pérez',
  customerContact: 'ana@example.com',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

const idempotencyRecord: IdempotencyRecord = {
  PK: 'IDEMP#req-key-0001',
  SK: 'REQUEST',
  requestHash,
  ticketId: TICKET_ID,
  ticketCode: 'UF-8K2P',
  createdAt: '2026-12-20T10:00:00.000Z',
  ttl: 1_766_288_400,
};

function makeEvent(
  options: {
    body?: string;
    headers?: Record<string, string>;
    pathParameters?: Record<string, string>;
  } = {},
): APIGatewayProxyEventV2 {
  return {
    headers: options.headers ?? { 'x-correlation-id': 'corr-test' },
    requestContext: { requestId: 'req-fallback' },
    pathParameters: options.pathParameters,
    body: options.body,
  } as unknown as APIGatewayProxyEventV2;
}

function makeGetCommandFake(): void {
  ddbMock.on(GetCommand).callsFake((input: unknown) => {
    const key = (input as { Key: { PK: string } }).Key;
    if (key.PK === 'IDEMP#req-key-0001') {
      return { Item: idempotencyRecord };
    }
    if (key.PK === `TICKET#${TICKET_ID}`) {
      return { Item: ticketRecord };
    }
    return {};
  });
}

let logSpy: jest.SpyInstance;

beforeEach(() => {
  ddbMock.reset();
  sqsMock.reset();
  process.env['TICKETS_TABLE_NAME'] = TABLE_NAME;
  process.env['TICKET_EVENTS_QUEUE_URL'] = QUEUE_URL;
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  logSpy.mockRestore();
  delete process.env['TICKETS_TABLE_NAME'];
  delete process.env['TICKET_EVENTS_QUEUE_URL'];
});

afterAll(() => {
  ddbMock.restore();
  sqsMock.restore();
});

describe('create-ticket handler', () => {
  it('responds 201 with idempotentReplay false and publishes TicketCreated to SQS', async () => {
    ddbMock.on(GetCommand).resolves({});
    ddbMock.on(TransactWriteCommand).resolves({});
    sqsMock.on(SendMessageCommand).resolves({ MessageId: 'msg-1' });

    const handler = buildCreateTicketHandler();
    const response = await handler(makeEvent({ body: JSON.stringify(validPayload) }));

    expect(response.statusCode).toBe(201);
    expect(response.headers?.['x-correlation-id']).toBe('corr-test');
    const body = JSON.parse(response.body ?? '{}') as {
      ticket: TicketRecord;
      idempotentReplay: boolean;
    };
    expect(body.idempotentReplay).toBe(false);
    expect(body.ticket.status).toBe('RECEIVED');
    expect(body.ticket.PK).toMatch(/^TICKET#/);

    const sqsCalls = sqsMock.commandCalls(SendMessageCommand);
    expect(sqsCalls).toHaveLength(1);
    expect(sqsCalls[0]?.args[0].input?.QueueUrl).toBe(QUEUE_URL);
    const message = JSON.parse(sqsCalls[0]?.args[0].input?.MessageBody ?? '{}') as {
      eventType: string;
      correlationId: string;
    };
    expect(message.eventType).toBe('TicketCreated');
    expect(message.correlationId).toBe('corr-test');
  });

  it('responds 200 with idempotentReplay true and publishes no event on replay', async () => {
    makeGetCommandFake();
    sqsMock.on(SendMessageCommand).resolves({ MessageId: 'msg-2' });

    const handler = buildCreateTicketHandler();
    const response = await handler(makeEvent({ body: JSON.stringify(validPayload) }));

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body ?? '{}') as { idempotentReplay: boolean };
    expect(body.idempotentReplay).toBe(true);
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('responds 400 with x-correlation-id for malformed JSON or invalid payload', async () => {
    ddbMock.on(GetCommand).resolves({});
    const handler = buildCreateTicketHandler();

    const malformed = await handler(
      makeEvent({ body: '{oops', headers: { 'x-correlation-id': 'corr-400' } }),
    );
    expect(malformed.statusCode).toBe(400);
    expect(malformed.headers?.['x-correlation-id']).toBe('corr-400');
    expect(JSON.parse(malformed.body ?? '{}')).toMatchObject({
      error: { code: 'INVALID_JSON' },
    });

    const invalidPayload = await handler(
      makeEvent({ body: JSON.stringify({ ...validPayload, deviceModel: 'x' }) }),
    );
    expect(invalidPayload.statusCode).toBe(400);
    expect(JSON.parse(invalidPayload.body ?? '{}')).toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    });
  });
});

describe('update-ticket-status handler', () => {
  it('responds 200 with the updated ticket and event on a valid transition', async () => {
    ddbMock.on(GetCommand).resolves({ Item: ticketRecord });
    ddbMock.on(TransactWriteCommand).resolves({});
    sqsMock.on(SendMessageCommand).resolves({ MessageId: 'msg-3' });

    const handler = buildUpdateTicketStatusHandler();
    const response = await handler(
      makeEvent({
        body: JSON.stringify({ toStatus: 'IN_DIAGNOSIS', actor: 'tech-1' }),
        pathParameters: { ticketId: TICKET_ID },
      }),
    );

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body ?? '{}') as {
      ticket: TicketRecord;
      event: { toStatus: string };
    };
    expect(body.ticket.status).toBe('IN_DIAGNOSIS');
    expect(body.event.toStatus).toBe('IN_DIAGNOSIS');
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(1);
  });

  it('responds 409 for an invalid transition and for a concurrent update, publishing nothing', async () => {
    ddbMock.on(GetCommand).resolves({ Item: ticketRecord });
    const handler = buildUpdateTicketStatusHandler();

    const invalid = await handler(
      makeEvent({
        body: JSON.stringify({ toStatus: 'READY' }),
        pathParameters: { ticketId: TICKET_ID },
      }),
    );
    expect(invalid.statusCode).toBe(409);
    expect(JSON.parse(invalid.body ?? '{}')).toMatchObject({
      error: { code: 'INVALID_STATUS_TRANSITION' },
    });

    ddbMock.reset();
    ddbMock.on(GetCommand).resolves({ Item: ticketRecord });
    ddbMock.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'Transaction canceled',
        CancellationReasons: [
          { Code: 'ConditionalCheckFailed' },
          { Code: 'None' },
          { Code: 'None' },
        ],
        $metadata: { httpStatusCode: 400, requestId: 'test-request-id' },
      }),
    );

    const concurrent = await handler(
      makeEvent({
        body: JSON.stringify({ toStatus: 'IN_DIAGNOSIS' }),
        pathParameters: { ticketId: TICKET_ID },
      }),
    );
    expect(concurrent.statusCode).toBe(409);
    expect(JSON.parse(concurrent.body ?? '{}')).toMatchObject({
      error: { code: 'CONCURRENT_UPDATE' },
    });
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0);
  });

  it('maps a ConditionalCheckFailedException-free unexpected DynamoDB error to 500', async () => {
    ddbMock.on(GetCommand).rejects(new Error('ddb offline'));
    const handler = buildUpdateTicketStatusHandler();

    const response = await handler(
      makeEvent({
        body: JSON.stringify({ toStatus: 'IN_DIAGNOSIS' }),
        pathParameters: { ticketId: TICKET_ID },
      }),
    );

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'INTERNAL_ERROR' },
    });
    expect(response.body).not.toContain('ddb offline');
  });
});
