import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { isAppError } from '../domain';
import { docClient } from '../lib/aws-clients';
import { getRequiredEnv } from '../lib/env';
import { errorResponse, getCorrelationId, jsonResponse } from '../lib/http';
import { createLogger } from '../lib/logger';
import { TicketReadRepository } from '../repositories/ticket-read-repository';
import { listTicketsByStatus, type TicketQueriesDeps } from '../services/ticket-queries';

export interface ListTicketsByStatusHandlerOverrides {
  readRepo?: TicketQueriesDeps['readRepo'];
}

export function buildListTicketsByStatusHandler(
  overrides: ListTicketsByStatusHandlerOverrides = {},
) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const correlationId = getCorrelationId(event);
    const startedAt = Date.now();
    const log = createLogger({ correlationId });

    try {
      const tableName = getRequiredEnv('TICKETS_TABLE_NAME');
      const query = event.queryStringParameters ?? {};
      const rawQuery: Record<string, unknown> = { status: query.status };
      if (query.limit !== undefined) {
        rawQuery.limit = query.limit;
      }
      if (query.nextToken !== undefined) {
        rawQuery.nextToken = query.nextToken;
      }

      const page = await listTicketsByStatus(
        { readRepo: overrides.readRepo ?? new TicketReadRepository(docClient, tableName) },
        rawQuery,
      );

      log.info('list_tickets_by_status', {
        action: 'list_tickets_by_status',
        status: query.status,
        count: page.items.length,
        durationMs: Date.now() - startedAt,
      });

      return jsonResponse(
        200,
        { items: page.items, ...(page.nextToken ? { nextToken: page.nextToken } : {}) },
        correlationId,
      );
    } catch (error) {
      const context = {
        action: 'list_tickets_by_status',
        durationMs: Date.now() - startedAt,
        error,
      };

      if (isAppError(error)) {
        log.warn('request_failed', context);
      } else {
        log.error('request_failed', context);
      }

      return errorResponse(error, correlationId);
    }
  };
}

export const handler = buildListTicketsByStatusHandler();
