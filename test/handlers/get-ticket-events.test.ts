import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { buildGetTicketEventsHandler } from '../../src/handlers/get-ticket-events';
import type { TicketHistoryEventRecord, TicketRecord } from '../../src/repositories/types';

const ddbMock = mockClient(DynamoDBDocumentClient);

const TABLE_NAME = 'TicketsTable';
const TICKET_ID = '550e8400-e29b-41d4-a716-446655440000';

const metadataRecord: TicketRecord = {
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

const eventRecords: TicketHistoryEventRecord[] = [
  {
    PK: `TICKET#${TICKET_ID}`,
    SK: 'EVENT#2026-12-20T10:00:00.000Z#e-1',
    eventId: 'e-1',
    fromStatus: null,
    toStatus: 'RECEIVED',
    actor: 'system',
    createdAt: '2026-12-20T10:00:00.000Z',
  },
  {
    PK: `TICKET#${TICKET_ID}`,
    SK: 'EVENT#2026-12-20T11:00:00.000Z#e-2',
    eventId: 'e-2',
    fromStatus: 'RECEIVED',
    toStatus: 'IN_DIAGNOSIS',
    actor: 'technician',
    createdAt: '2026-12-20T11:00:00.000Z',
  },
];

function makeEvent(pathParameters?: Record<string, string>): APIGatewayProxyEventV2 {
  return {
    headers: { 'x-correlation-id': 'corr-events' },
    requestContext: { requestId: 'req-fallback' },
    pathParameters,
  } as unknown as APIGatewayProxyEventV2;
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

describe('get-ticket-events handler', () => {
  it('responds 200 with { ticketId, events } queried chronologically (ScanIndexForward true)', async () => {
    ddbMock.on(GetCommand).resolves({ Item: metadataRecord });
    ddbMock.on(QueryCommand).resolves({ Items: eventRecords });

    const handler = buildGetTicketEventsHandler();
    const response = await handler(makeEvent({ ticketId: TICKET_ID }));

    expect(response.statusCode).toBe(200);
    expect(response.headers?.['x-correlation-id']).toBe('corr-events');

    const queryInput = ddbMock.commandCalls(QueryCommand)[0]?.args[0].input;
    expect(queryInput?.KeyConditionExpression).toBe('PK = :pk AND begins_with(SK, :prefix)');
    expect(queryInput?.ScanIndexForward).toBe(true);

    const body = JSON.parse(response.body ?? '{}') as {
      ticketId: string;
      events: TicketHistoryEventRecord[];
    };
    expect(body.ticketId).toBe(TICKET_ID);
    expect(body.events.map((event) => event.eventId)).toEqual(['e-1', 'e-2']);
  });

  it('responds 400 when ticketId is not a valid UUID', async () => {
    const handler = buildGetTicketEventsHandler();

    const response = await handler(makeEvent({ ticketId: 'no-es-un-uuid' }));

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    });
    expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0);
  });

  it('responds 404 when the ticket does not exist in DynamoDB', async () => {
    ddbMock.on(GetCommand).resolves({});
    ddbMock.on(QueryCommand).resolves({ Items: eventRecords });

    const handler = buildGetTicketEventsHandler();
    const response = await handler(makeEvent({ ticketId: TICKET_ID }));

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'TICKET_NOT_FOUND' },
    });
  });

  it('responds 500 without leaking details when DynamoDB fails unexpectedly', async () => {
    ddbMock.on(GetCommand).rejects(new Error('secret ddb internals'));

    const handler = buildGetTicketEventsHandler();
    const response = await handler(makeEvent({ ticketId: TICKET_ID }));

    expect(response.statusCode).toBe(500);
    expect(response.headers?.['x-correlation-id']).toBe('corr-events');
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
    expect(response.body).not.toContain('secret ddb internals');
  });
});
