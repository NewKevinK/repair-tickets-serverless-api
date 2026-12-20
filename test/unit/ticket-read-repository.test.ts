import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { docClient } from '../../src/lib/aws-clients';
import { TicketReadRepository } from '../../src/repositories/ticket-read-repository';
import type {
  IdempotencyRecord,
  PublicLookupRecord,
  TicketHistoryEventRecord,
  TicketRecord,
} from '../../src/repositories/types';

const ddbMock = mockClient(DynamoDBDocumentClient);
const repo = new TicketReadRepository(docClient, 'TicketsTable');

const lookupItem: PublicLookupRecord = {
  PK: 'CODE#UF-8K2P',
  SK: 'LOOKUP',
  ticketId: 't-1',
  ticketCode: 'UF-8K2P',
  deviceModel: 'iPhone 15',
  status: 'RECEIVED',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

const metadataItem: TicketRecord = {
  PK: 'TICKET#t-1',
  SK: 'METADATA',
  GSI1PK: 'STATUS#RECEIVED',
  GSI1SK: '2026-12-20T10:00:00.000Z#t-1',
  ticketId: 't-1',
  ticketCode: 'UF-8K2P',
  status: 'RECEIVED',
  deviceModel: 'iPhone 15',
  issueDescription: 'No enciende',
  customerName: 'Ana',
  customerContact: 'ana@example.com',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

const eventItem: TicketHistoryEventRecord = {
  PK: 'TICKET#t-1',
  SK: 'EVENT#2026-12-20T10:00:00.000Z#e-1',
  eventId: 'e-1',
  fromStatus: null,
  toStatus: 'RECEIVED',
  actor: 'system',
  createdAt: '2026-12-20T10:00:00.000Z',
};

beforeEach(() => {
  ddbMock.reset();
});

afterAll(() => {
  ddbMock.restore();
});

describe('TicketReadRepository reads', () => {
  it('sends exact GetCommands for code lookup and metadata, returning null when Item is absent', async () => {
    ddbMock.on(GetCommand).resolves({ Item: lookupItem });

    const lookup = await repo.getPublicTicketByCode('UF-8K2P');

    expect(lookup).toEqual(lookupItem);
    expect(ddbMock.commandCalls(GetCommand)[0]?.args[0].input).toMatchObject({
      TableName: 'TicketsTable',
      Key: { PK: 'CODE#UF-8K2P', SK: 'LOOKUP' },
    });

    ddbMock.reset();
    ddbMock.on(GetCommand).resolves({ Item: metadataItem });

    const metadata = await repo.getTicketById('t-1');

    expect(metadata).toEqual(metadataItem);
    expect(ddbMock.commandCalls(GetCommand)[0]?.args[0].input).toMatchObject({
      TableName: 'TicketsTable',
      Key: { PK: 'TICKET#t-1', SK: 'METADATA' },
    });

    ddbMock.reset();
    ddbMock.on(GetCommand).resolves({});

    await expect(repo.getPublicTicketByCode('UF-MISS')).resolves.toBeNull();
    await expect(repo.getTicketById('t-missing')).resolves.toBeNull();
  });

  it('queries GSI1 with ScanIndexForward false, Limit and ExclusiveStartKey', async () => {
    const lastKey = { GSI1PK: 'STATUS#IN_REPAIR', GSI1SK: '2026-12-19T10:00:00.000Z#t-9' };
    ddbMock.on(QueryCommand).resolves({
      Items: [
        { ...metadataItem, status: 'IN_REPAIR' },
        { ...metadataItem, ticketId: 't-2' },
      ],
      LastEvaluatedKey: lastKey,
    });

    const page = await repo.listTicketsByStatus({
      status: 'IN_REPAIR',
      limit: 25,
      exclusiveStartKey: lastKey,
    });

    const input = ddbMock.commandCalls(QueryCommand)[0]?.args[0].input;
    expect(input).toMatchObject({
      TableName: 'TicketsTable',
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'STATUS#IN_REPAIR' },
      ScanIndexForward: false,
      Limit: 25,
      ExclusiveStartKey: lastKey,
    });
    expect(page.items).toHaveLength(2);
    expect(page.lastEvaluatedKey).toEqual(lastKey);
  });

  it('queries ticket events with begins_with(SK, EVENT#) in chronological order', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [eventItem] });

    const events = await repo.listTicketEvents('t-1');

    const input = ddbMock.commandCalls(QueryCommand)[0]?.args[0].input;
    expect(input).toMatchObject({
      TableName: 'TicketsTable',
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': 'TICKET#t-1', ':prefix': 'EVENT#' },
      ScanIndexForward: true,
    });
    expect(events).toEqual([eventItem]);
  });

  it('queries IDEMP#<key>/REQUEST and returns the record or null', async () => {
    const record: IdempotencyRecord = {
      PK: 'IDEMP#req-key-1',
      SK: 'REQUEST',
      requestHash: 'hash-1',
      ticketId: 't-1',
      ticketCode: 'UF-8K2P',
      createdAt: '2026-12-20T10:00:00.000Z',
      ttl: 1_766_231_200,
    };

    ddbMock.on(GetCommand).resolves({ Item: record });

    await expect(repo.getIdempotencyRecord('req-key-1')).resolves.toEqual(record);
    expect(ddbMock.commandCalls(GetCommand)[0]?.args[0].input).toMatchObject({
      TableName: 'TicketsTable',
      Key: { PK: 'IDEMP#req-key-1', SK: 'REQUEST' },
    });

    ddbMock.reset();
    ddbMock.on(GetCommand).resolves({});

    await expect(repo.getIdempotencyRecord('unknown')).resolves.toBeNull();
  });
});
