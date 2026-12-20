import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { isAppError } from '../domain';
import { docClient, sqsClient } from '../lib/aws-clients';
import { getRequiredEnv } from '../lib/env';
import { errorResponse, getCorrelationId, jsonResponse, parseJsonBody } from '../lib/http';
import { createLogger } from '../lib/logger';
import { SqsEventPublisher, type TicketEventPublisher } from '../repositories/event-publisher';
import { TicketReadRepository } from '../repositories/ticket-read-repository';
import { TicketWriteRepository } from '../repositories/ticket-write-repository';
import { updateTicketStatus } from '../services/update-ticket-status';

export interface UpdateTicketStatusHandlerOverrides {
  readRepo?: Pick<TicketReadRepository, 'getTicketById'>;
  writeRepo?: Pick<TicketWriteRepository, 'updateTicketStatusTransaction'>;
  eventPublisher?: TicketEventPublisher;
}

export function buildUpdateTicketStatusHandler(overrides: UpdateTicketStatusHandlerOverrides = {}) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const correlationId = getCorrelationId(event);
    const startedAt = Date.now();
    const log = createLogger({ correlationId });
    const ticketId = event.pathParameters?.ticketId;

    try {
      const tableName = getRequiredEnv('TICKETS_TABLE_NAME');
      const queueUrl = getRequiredEnv('TICKET_EVENTS_QUEUE_URL');
      const rawBody = parseJsonBody(event.body);

      const result = await updateTicketStatus(
        {
          readRepo: overrides.readRepo ?? new TicketReadRepository(docClient, tableName),
          writeRepo: overrides.writeRepo ?? new TicketWriteRepository(docClient, tableName),
          eventPublisher: overrides.eventPublisher ?? new SqsEventPublisher(sqsClient, queueUrl),
        },
        ticketId,
        rawBody,
        correlationId,
      );

      log.info('update_ticket_status', {
        action: 'update_ticket_status',
        ticketId: result.ticket.ticketId,
        fromStatus: result.event.fromStatus,
        toStatus: result.event.toStatus,
        durationMs: Date.now() - startedAt,
      });

      return jsonResponse(200, { ticket: result.ticket, event: result.event }, correlationId);
    } catch (error) {
      const context = {
        action: 'update_ticket_status',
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

export const handler = buildUpdateTicketStatusHandler();
