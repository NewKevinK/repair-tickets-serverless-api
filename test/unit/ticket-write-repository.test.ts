import { mockClient } from 'aws-sdk-client-mock';
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { docClient } from '../../src/lib/aws-clients';
import { TicketWriteRepository } from '../../src/repositories/ticket-write-repository';
import type {
  IdempotencyRecord,
  NotificationRecord,
  PublicLookupRecord,
  TicketHistoryEventRecord,
  TicketRecord,
} from '../../src/repositories/types';

const ddbMock = mockClient(DynamoDBDocumentClient);
const repo = new TicketWriteRepository(docClient, 'TicketsTable');

const ticket: TicketRecord = {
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

const lookup: PublicLookupRecord = {
  PK: 'CODE#UF-8K2P',
  SK: 'LOOKUP',
  ticketId: 't-1',
  ticketCode: 'UF-8K2P',
  deviceModel: 'iPhone 15',
  status: 'RECEIVED',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

const createEvent: TicketHistoryEventRecord = {
  PK: 'TICKET#t-1',
  SK: 'EVENT#2026-12-20T10:00:00.000Z#e-1',
  eventId: 'e-1',
  fromStatus: null,
  toStatus: 'RECEIVED',
  actor: 'system',
  createdAt: '2026-12-20T10:00:00.000Z',
};

const idempotency: IdempotencyRecord = {
  PK: 'IDEMP#req-key-1',
  SK: 'REQUEST',
  requestHash: 'hash-1',
  ticketId: 't-1',
  ticketCode: 'UF-8K2P',
  createdAt: '2026-12-20T10:00:00.000Z',
  ttl: 1_766_317_600,
};

const updateEvent: TicketHistoryEventRecord = {
  PK: 'TICKET#t-1',
  SK: 'EVENT#2026-12-20T11:00:00.000Z#e-2',
  eventId: 'e-2',
  fromStatus: 'RECEIVED',
  toStatus: 'IN_DIAGNOSIS',
  actor: 'technician',
  createdAt: '2026-12-20T11:00:00.000Z',
};

function transactionCanceled(reasonCodes: Array<string | undefined>): TransactionCanceledException {
  return new TransactionCanceledException({
    message: 'Transaction canceled, reasons indicate a conditional check failed',
    CancellationReasons: reasonCodes.map((Code) => ({ Code })),
    $metadata: { httpStatusCode: 400, requestId: 'test-request-id' },
  });
}

type PutItem = { Put?: { TableName: string; Item: unknown; ConditionExpression?: string } };
type UpdateItem = {
  Update?: {
    TableName: string;
    Key: unknown;
    UpdateExpression?: string;
    ConditionExpression?: string;
    ExpressionAttributeNames?: Record<string, string>;
    ExpressionAttributeValues?: Record<string, unknown>;
  };
};

function lastTransactInput(): Record<string, unknown> | undefined {
  return ddbMock.commandCalls(TransactWriteCommand).at(-1)?.args[0].input as
    Record<string, unknown> | undefined;
}

beforeEach(() => {
  ddbMock.reset();
});

afterAll(() => {
  ddbMock.restore();
});

describe('TicketWriteRepository', () => {
  it('createTicketTransaction sends 4 conditional Puts in order and translates CancellationReasons[1]/[3], rethrowing the rest', async () => {
    ddbMock.on(TransactWriteCommand).resolves({});

    await expect(
      repo.createTicketTransaction({ ticket, lookup, event: createEvent, idempotency }),
    ).resolves.toEqual({ outcome: 'created' });

    const items = (lastTransactInput()?.['TransactItems'] ?? []) as (PutItem & UpdateItem)[];
    expect(items).toHaveLength(4);
    expect(items[0]?.Put?.Item).toEqual(ticket);
    expect(items[1]?.Put?.Item).toEqual(lookup);
    expect(items[2]?.Put?.Item).toEqual(createEvent);
    expect(items[3]?.Put?.Item).toEqual(idempotency);
    for (const item of items) {
      expect(item.Put?.TableName).toBe('TicketsTable');
      expect(item.Put?.ConditionExpression).toBe('attribute_not_exists(PK)');
    }
    ddbMock.reset();
    ddbMock
      .on(TransactWriteCommand)
      .rejects(transactionCanceled([undefined, undefined, undefined, 'ConditionalCheckFailed']));

    await expect(
      repo.createTicketTransaction({ ticket, lookup, event: createEvent, idempotency }),
    ).resolves.toEqual({ outcome: 'idempotency_conflict' });

    ddbMock.reset();
    ddbMock
      .on(TransactWriteCommand)
      .rejects(transactionCanceled([undefined, 'ConditionalCheckFailed', undefined, undefined]));

    await expect(
      repo.createTicketTransaction({ ticket, lookup, event: createEvent, idempotency }),
    ).resolves.toEqual({ outcome: 'code_collision' });

    ddbMock.reset();
    ddbMock.on(TransactWriteCommand).rejects(new Error('network down'));

    await expect(
      repo.createTicketTransaction({ ticket, lookup, event: createEvent, idempotency }),
    ).rejects.toThrow('network down');

    ddbMock.reset();
    ddbMock
      .on(TransactWriteCommand)
      .rejects(transactionCanceled(['ItemCollectionSizeLimitExceeded']));

    await expect(
      repo.createTicketTransaction({ ticket, lookup, event: createEvent, idempotency }),
    ).rejects.toThrow(TransactionCanceledException);
  });

  it('updateTicketStatusTransaction updates METADATA (with GSI1), LOOKUP and puts the event', async () => {
    ddbMock.on(TransactWriteCommand).resolves({});

    await expect(
      repo.updateTicketStatusTransaction({
        ticketId: 't-1',
        ticketCode: 'UF-8K2P',
        expectedStatus: 'RECEIVED',
        toStatus: 'IN_DIAGNOSIS',
        updatedAt: '2026-12-20T11:00:00.000Z',
        event: updateEvent,
      }),
    ).resolves.toEqual({ outcome: 'updated' });

    const items = (lastTransactInput()?.['TransactItems'] ?? []) as (PutItem & UpdateItem)[];
    expect(items).toHaveLength(3);

    const metadataUpdate = items[0]?.Update;
    expect(metadataUpdate?.Key).toEqual({ PK: 'TICKET#t-1', SK: 'METADATA' });
    expect(metadataUpdate?.UpdateExpression).toBe(
      'SET #status = :toStatus, updatedAt = :updatedAt, GSI1PK = :gsi1pk, GSI1SK = :gsi1sk',
    );
    expect(metadataUpdate?.ConditionExpression).toBe('#status = :expectedStatus');
    expect(metadataUpdate?.ExpressionAttributeNames).toEqual({ '#status': 'status' });
    expect(metadataUpdate?.ExpressionAttributeValues).toEqual({
      ':toStatus': 'IN_DIAGNOSIS',
      ':updatedAt': '2026-12-20T11:00:00.000Z',
      ':gsi1pk': 'STATUS#IN_DIAGNOSIS',
      ':gsi1sk': '2026-12-20T11:00:00.000Z#t-1',
      ':expectedStatus': 'RECEIVED',
    });

    const lookupUpdate = items[1]?.Update;
    expect(lookupUpdate?.Key).toEqual({ PK: 'CODE#UF-8K2P', SK: 'LOOKUP' });
    expect(lookupUpdate?.UpdateExpression).toBe('SET #status = :toStatus, updatedAt = :updatedAt');
    expect(lookupUpdate?.ConditionExpression).toBe('attribute_exists(PK)');
    expect(lookupUpdate?.ExpressionAttributeValues).toEqual({
      ':toStatus': 'IN_DIAGNOSIS',
      ':updatedAt': '2026-12-20T11:00:00.000Z',
    });

    expect(items[2]?.Put?.Item).toEqual(updateEvent);
    expect(items[2]?.Put?.ConditionExpression).toBe('attribute_not_exists(PK)');
  });

  it('updateTicketStatusTransaction returns concurrent_update on CancellationReasons[0] and rethrows others', async () => {
    ddbMock
      .on(TransactWriteCommand)
      .rejects(transactionCanceled(['ConditionalCheckFailed', undefined, undefined]));

    await expect(
      repo.updateTicketStatusTransaction({
        ticketId: 't-1',
        ticketCode: 'UF-8K2P',
        expectedStatus: 'RECEIVED',
        toStatus: 'IN_DIAGNOSIS',
        updatedAt: '2026-12-20T11:00:00.000Z',
        event: updateEvent,
      }),
    ).resolves.toEqual({ outcome: 'concurrent_update' });

    ddbMock.reset();
    ddbMock.on(TransactWriteCommand).rejects(new Error('unexpected'));

    await expect(
      repo.updateTicketStatusTransaction({
        ticketId: 't-1',
        ticketCode: 'UF-8K2P',
        expectedStatus: 'RECEIVED',
        toStatus: 'IN_DIAGNOSIS',
        updatedAt: '2026-12-20T11:00:00.000Z',
        event: updateEvent,
      }),
    ).rejects.toThrow('unexpected');
  });

  it('recordNotificationSent returns recorded, duplicate on ConditionalCheckFailedException and rethrows others', async () => {
    const record: NotificationRecord = {
      PK: 'TICKET#t-1',
      SK: 'NOTIF#e-1',
      eventId: 'e-1',
      eventType: 'TicketCreated',
      processedAt: '2026-12-20T10:05:00.000Z',
      ttl: 2_592_000 + 1_766_202_000,
    };

    ddbMock.on(PutCommand).resolves({});

    await expect(repo.recordNotificationSent(record)).resolves.toBe('recorded');
    expect(ddbMock.commandCalls(PutCommand)[0]?.args[0].input).toMatchObject({
      TableName: 'TicketsTable',
      Item: record,
      ConditionExpression: 'attribute_not_exists(PK)',
    });

    ddbMock.reset();
    ddbMock.on(PutCommand).rejects(
      new ConditionalCheckFailedException({
        message: 'The conditional request failed',
        $metadata: { httpStatusCode: 400, requestId: 'test-request-id' },
      }),
    );

    await expect(repo.recordNotificationSent(record)).resolves.toBe('duplicate');

    ddbMock.reset();
    ddbMock.on(PutCommand).rejects(new Error('ddb offline'));

    await expect(repo.recordNotificationSent(record)).rejects.toThrow('ddb offline');
  });
});
