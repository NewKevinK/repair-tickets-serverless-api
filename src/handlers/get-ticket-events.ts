import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { isAppError } from '../domain';
import { docClient } from '../lib/aws-clients';
import { getRequiredEnv } from '../lib/env';
import { errorResponse, getCorrelationId, jsonResponse } from '../lib/http';
import { createLogger } from '../lib/logger';
import { TicketReadRepository } from '../repositories/ticket-read-repository';
import { getTicketEvents, type TicketQueriesDeps } from '../services/ticket-queries';

export interface GetTicketEventsHandlerOverrides {
  readRepo?: TicketQueriesDeps['readRepo'];
}

export function buildGetTicketEventsHandler(overrides: GetTicketEventsHandlerOverrides = {}) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const correlationId = getCorrelationId(event);
    const startedAt = Date.now();
    const log = createLogger({ correlationId });
    const ticketId = event.pathParameters?.ticketId;

    try {
      const tableName = getRequiredEnv('TICKETS_TABLE_NAME');

      const result = await getTicketEvents(
        { readRepo: overrides.readRepo ?? new TicketReadRepository(docClient, tableName) },
        ticketId,
      );

      log.info('get_ticket_events', {
        action: 'get_ticket_events',
        ticketId: result.ticketId,
        eventCount: result.events.length,
        durationMs: Date.now() - startedAt,
      });

      return jsonResponse(200, result, correlationId);
    } catch (error) {
      const context = {
        action: 'get_ticket_events',
        ...(ticketId !== undefined ? { ticketId } : {}),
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

export const handler = buildGetTicketEventsHandler();
