import {
  GetCommand,
  QueryCommand,
  type DynamoDBDocumentClient,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb';
import type { TicketStatus } from '../domain';
import { idempotencyKey, publicLookupKey, ticketEventsPrefix, ticketMetadataKey } from './keys';
import type {
  IdempotencyRecord,
  PublicLookupRecord,
  TicketHistoryEventRecord,
  TicketRecord,
} from './types';

export interface ListTicketsParams {
  status: TicketStatus;
  limit: number;
  exclusiveStartKey?: Record<string, unknown>;
}

export interface TicketPage {
  items: TicketRecord[];
  lastEvaluatedKey?: Record<string, unknown>;
}

export class TicketReadRepository {
  constructor(
    private readonly docClient: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  async getPublicTicketByCode(ticketCode: string): Promise<PublicLookupRecord | null> {
    const result = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: publicLookupKey(ticketCode),
      }),
    );

    return result.Item ? (result.Item as PublicLookupRecord) : null;
  }

  async listTicketsByStatus(params: ListTicketsParams): Promise<TicketPage> {
    const result = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': `STATUS#${params.status}` },
        ScanIndexForward: false,
        Limit: params.limit,
        ...(params.exclusiveStartKey
          ? {
              ExclusiveStartKey: params.exclusiveStartKey as QueryCommandInput['ExclusiveStartKey'],
            }
          : {}),
      }),
    );

    return {
      items: (result.Items ?? []) as TicketRecord[],
      ...(result.LastEvaluatedKey ? { lastEvaluatedKey: result.LastEvaluatedKey } : {}),
    };
  }

  async getTicketById(ticketId: string): Promise<TicketRecord | null> {
    const result = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: ticketMetadataKey(ticketId),
      }),
    );

    return result.Item ? (result.Item as TicketRecord) : null;
  }

  async listTicketEvents(ticketId: string): Promise<TicketHistoryEventRecord[]> {
    const result = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: {
          ':pk': ticketMetadataKey(ticketId).PK,
          ':prefix': ticketEventsPrefix(),
        },
        ScanIndexForward: true,
      }),
    );

    return (result.Items ?? []) as TicketHistoryEventRecord[];
  }

  async getIdempotencyRecord(key: string): Promise<IdempotencyRecord | null> {
    const result = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: idempotencyKey(key),
      }),
    );

    return result.Item ? (result.Item as IdempotencyRecord) : null;
  }
}
