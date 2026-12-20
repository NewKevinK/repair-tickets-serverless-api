import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb';
import {
  PutCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import type { NativeAttributeValue } from '@aws-sdk/util-dynamodb';
import type { TicketStatus } from '../domain';
import { publicLookupKey, statusGsiKey, ticketMetadataKey } from './keys';
import type {
  IdempotencyRecord,
  NotificationRecord,
  PublicLookupRecord,
  TicketHistoryEventRecord,
  TicketRecord,
} from './types';

export type CreateTransactionResult =
  { outcome: 'created' } | { outcome: 'code_collision' } | { outcome: 'idempotency_conflict' };

export type UpdateStatusResult = { outcome: 'updated' } | { outcome: 'concurrent_update' };

export type NotificationRecordResult = 'recorded' | 'duplicate';

export interface CreateTicketTransactionInput {
  ticket: TicketRecord;
  lookup: PublicLookupRecord;
  event: TicketHistoryEventRecord;
  idempotency: IdempotencyRecord;
}

export interface UpdateTicketStatusTransactionInput {
  ticketId: string;
  ticketCode: string;
  expectedStatus: TicketStatus;
  toStatus: TicketStatus;
  updatedAt: string;
  event: TicketHistoryEventRecord;
}

type NativeItem = Record<string, NativeAttributeValue>;

function toNativeItem(record: object): NativeItem {
  return record as NativeItem;
}

function cancellationReasonCodes(error: unknown): string[] | null {
  if (!(error instanceof TransactionCanceledException)) {
    return null;
  }

  return (error.CancellationReasons ?? []).map((reason) => reason.Code ?? '');
}

export class TicketWriteRepository {
  constructor(
    private readonly docClient: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  async createTicketTransaction(
    input: CreateTicketTransactionInput,
  ): Promise<CreateTransactionResult> {
    try {
      await this.docClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.tableName,
                Item: toNativeItem(input.ticket),
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: toNativeItem(input.lookup),
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: toNativeItem(input.event),
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: toNativeItem(input.idempotency),
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
          ],
        }),
      );

      return { outcome: 'created' };
    } catch (error) {
      const codes = cancellationReasonCodes(error);

      if (codes === null) {
        throw error;
      }
      if (codes[3] === 'ConditionalCheckFailed') {
        return { outcome: 'idempotency_conflict' };
      }
      if (codes[1] === 'ConditionalCheckFailed') {
        return { outcome: 'code_collision' };
      }

      throw error;
    }
  }

  async updateTicketStatusTransaction(
    input: UpdateTicketStatusTransactionInput,
  ): Promise<UpdateStatusResult> {
    const gsi1 = statusGsiKey(input.toStatus, input.updatedAt, input.ticketId);

    try {
      await this.docClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.tableName,
                Key: ticketMetadataKey(input.ticketId),
                UpdateExpression:
                  'SET #status = :toStatus, updatedAt = :updatedAt, GSI1PK = :gsi1pk, GSI1SK = :gsi1sk',
                ConditionExpression: '#status = :expectedStatus',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: {
                  ':toStatus': input.toStatus,
                  ':updatedAt': input.updatedAt,
                  ':gsi1pk': gsi1.GSI1PK,
                  ':gsi1sk': gsi1.GSI1SK,
                  ':expectedStatus': input.expectedStatus,
                },
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: publicLookupKey(input.ticketCode),
                UpdateExpression: 'SET #status = :toStatus, updatedAt = :updatedAt',
                ConditionExpression: 'attribute_exists(PK)',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: {
                  ':toStatus': input.toStatus,
                  ':updatedAt': input.updatedAt,
                },
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: toNativeItem(input.event),
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
          ],
        }),
      );

      return { outcome: 'updated' };
    } catch (error) {
      const codes = cancellationReasonCodes(error);

      if (codes !== null && codes[0] === 'ConditionalCheckFailed') {
        return { outcome: 'concurrent_update' };
      }

      throw error;
    }
  }

  async recordNotificationSent(record: NotificationRecord): Promise<NotificationRecordResult> {
    try {
      await this.docClient.send(
        new PutCommand({
          TableName: this.tableName,
          Item: toNativeItem(record),
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );

      return 'recorded';
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) {
        return 'duplicate';
      }

      throw error;
    }
  }
}
