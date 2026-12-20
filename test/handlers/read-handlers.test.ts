import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { decodeCursor } from '../../src/lib/http';
import { buildGetTicketByCodeHandler } from '../../src/handlers/get-ticket-by-code';
import { buildListTicketsByStatusHandler } from '../../src/handlers/list-tickets-by-status';
import type { PublicLookupRecord, TicketRecord } from '../../src/repositories/types';

const ddbMock = mockClient(DynamoDBDocumentClient);

const TABLE_NAME = 'TicketsTable';
const TICKET_ID = '550e8400-e29b-41d4-a716-446655440000';

const lookupRecord = {
  PK: 'CODE#UF-8K2P',
  SK: 'LOOKUP',
  ticketId: TICKET_ID,
  ticketCode: 'UF-8K2P',
  deviceModel: 'iPhone 15',
  status: 'RECEIVED',
  updatedAt: '2026-12-20T10:00:00.000Z',
  issueDescription: 'No enciende',
  customerName: 'Ana Pérez',
  customerContact: 'ana@example.com',
} as PublicLookupRecord;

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

const lastKey = { GSI1PK: 'STATUS#RECEIVED', GSI1SK: '2026-12-19T10:00:00.000Z#t-9' };

function makeEvent(
  options: {
    pathParameters?: Record<string, string>;
    queryStringParameters?: Record<string, string>;
    headers?: Record<string, string>;
  } = {},
): APIGatewayProxyEventV2 {
  return {
    headers: options.headers ?? { 'x-correlation-id': 'corr-read' },
    requestContext: { requestId: 'req-fallback' },
    pathParameters: options.pathParameters,
    queryStringParameters: options.queryStringParameters,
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

describe('get-ticket-by-code handler', () => {
  it('normalizes the path parameter and responds 200 with only the 4 public keys', async () => {
    ddbMock.on(GetCommand).resolves({ Item: lookupRecord });

    const handler = buildGetTicketByCodeHandler();
    const response = await handler(makeEvent({ pathParameters: { ticketCode: ' uf-8k2p ' } }));

    expect(response.statusCode).toBe(200);
    expect(response.headers?.['x-correlation-id']).toBe('corr-read');
    expect(ddbMock.commandCalls(GetCommand)[0]?.args[0].input).toMatchObject({
      TableName: TABLE_NAME,
      Key: { PK: 'CODE#UF-8K2P', SK: 'LOOKUP' },
    });
    const body = JSON.parse(response.body ?? '{}') as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['deviceModel', 'status', 'ticketCode', 'updatedAt']);
    expect(response.body).not.toContain('ana@example.com');
    expect(response.body).not.toContain(TICKET_ID);
  });

  it('responds 400 for an invalid code and 404 when the ticket does not exist', async () => {
    const handler = buildGetTicketByCodeHandler();

    const invalid = await handler(makeEvent({ pathParameters: { ticketCode: 'no-es-codigo' } }));
    expect(invalid.statusCode).toBe(400);
    expect(JSON.parse(invalid.body ?? '{}')).toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    });

    ddbMock.on(GetCommand).resolves({});
    const missing = await handler(makeEvent({ pathParameters: { ticketCode: 'UF-ABCD' } }));
    expect(missing.statusCode).toBe(404);
    expect(JSON.parse(missing.body ?? '{}')).toMatchObject({
      error: { code: 'TICKET_NOT_FOUND' },
    });
  });
});

describe('list-tickets-by-status handler', () => {
  it('queries GSI1 (never Scan) and returns items with an encoded nextToken', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [metadataRecord], LastEvaluatedKey: lastKey });

    const handler = buildListTicketsByStatusHandler();
    const response = await handler(
      makeEvent({ queryStringParameters: { status: 'RECEIVED', limit: '1' } }),
    );

    expect(response.statusCode).toBe(200);
    const input = ddbMock.commandCalls(QueryCommand)[0]?.args[0].input;
    expect(input?.IndexName).toBe('GSI1');
    expect(input?.KeyConditionExpression).toBe('GSI1PK = :pk');
    expect(input?.ExpressionAttributeValues).toEqual({ ':pk': 'STATUS#RECEIVED' });
    expect(input?.Limit).toBe(1);

    const body = JSON.parse(response.body ?? '{}') as {
      items: TicketRecord[];
      nextToken: string;
    };
    expect(body.items).toEqual([metadataRecord]);
    expect(decodeCursor(body.nextToken)).toEqual(lastKey);
  });

  it('responds 400 for invalid status, out-of-range limit or corrupt nextToken', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const handler = buildListTicketsByStatusHandler();

    const badStatus = await handler(makeEvent({ queryStringParameters: { status: 'BOGUS' } }));
    expect(badStatus.statusCode).toBe(400);

    const badLimit = await handler(
      makeEvent({ queryStringParameters: { status: 'RECEIVED', limit: '500' } }),
    );
    expect(badLimit.statusCode).toBe(400);

    const corruptToken = await handler(
      makeEvent({ queryStringParameters: { status: 'RECEIVED', nextToken: '###corrupt###' } }),
    );
    expect(corruptToken.statusCode).toBe(400);
    expect(JSON.parse(corruptToken.body ?? '{}')).toMatchObject({
      error: { code: 'INVALID_NEXT_TOKEN' },
    });
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0);
  });
});
