import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { isAppError } from '../domain';
import { docClient } from '../lib/aws-clients';
import { getRequiredEnv } from '../lib/env';
import { errorResponse, getCorrelationId, jsonResponse } from '../lib/http';
import { createLogger } from '../lib/logger';
import { TicketReadRepository } from '../repositories/ticket-read-repository';
import { getPublicTicketByCode, type TicketQueriesDeps } from '../services/ticket-queries';

export interface GetTicketByCodeHandlerOverrides {
  readRepo?: TicketQueriesDeps['readRepo'];
}

export function buildGetTicketByCodeHandler(overrides: GetTicketByCodeHandlerOverrides = {}) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const correlationId = getCorrelationId(event);
    const startedAt = Date.now();
    const log = createLogger({ correlationId });

    try {
      const tableName = getRequiredEnv('TICKETS_TABLE_NAME');
      const ticketCode = event.pathParameters?.ticketCode;

      const view = await getPublicTicketByCode(
        { readRepo: overrides.readRepo ?? new TicketReadRepository(docClient, tableName) },
        ticketCode,
      );

      log.info('get_ticket_by_code', {
        action: 'get_ticket_by_code',
        ticketCode: view.ticketCode,
        durationMs: Date.now() - startedAt,
      });

      return jsonResponse(200, view, correlationId);
    } catch (error) {
      const context = {
        action: 'get_ticket_by_code',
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

export const handler = buildGetTicketByCodeHandler();
