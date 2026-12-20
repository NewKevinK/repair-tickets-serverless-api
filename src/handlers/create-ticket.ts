import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { isAppError } from '../domain';
import { docClient, sqsClient } from '../lib/aws-clients';
import { getRequiredEnv } from '../lib/env';
import { errorResponse, getCorrelationId, jsonResponse, parseJsonBody } from '../lib/http';
import { createLogger } from '../lib/logger';
import { SqsEventPublisher, type TicketEventPublisher } from '../repositories/event-publisher';
import { TicketReadRepository } from '../repositories/ticket-read-repository';
import { TicketWriteRepository } from '../repositories/ticket-write-repository';
import { createTicket } from '../services/create-ticket';

export interface CreateTicketHandlerOverrides {
  readRepo?: Pick<TicketReadRepository, 'getIdempotencyRecord' | 'getTicketById'>;
  writeRepo?: Pick<TicketWriteRepository, 'createTicketTransaction'>;
  eventPublisher?: TicketEventPublisher;
}

export function buildCreateTicketHandler(overrides: CreateTicketHandlerOverrides = {}) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const correlationId = getCorrelationId(event);
    const startedAt = Date.now();
    const log = createLogger({ correlationId });

    try {
      const tableName = getRequiredEnv('TICKETS_TABLE_NAME');
      const queueUrl = getRequiredEnv('TICKET_EVENTS_QUEUE_URL');
      const rawBody = parseJsonBody(event.body);

      const result = await createTicket(
        {
          readRepo: overrides.readRepo ?? new TicketReadRepository(docClient, tableName),
          writeRepo: overrides.writeRepo ?? new TicketWriteRepository(docClient, tableName),
          eventPublisher: overrides.eventPublisher ?? new SqsEventPublisher(sqsClient, queueUrl),
        },
        rawBody,
        correlationId,
      );

      log.info('create_ticket', {
        action: 'create_ticket',
        ticketId: result.ticket.ticketId,
        durationMs: Date.now() - startedAt,
        idempotentReplay: result.idempotentReplay,
      });

      return jsonResponse(
        result.idempotentReplay ? 200 : 201,
        { ticket: result.ticket, idempotentReplay: result.idempotentReplay },
        correlationId,
      );
    } catch (error) {
      const context = {
        action: 'create_ticket',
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

export const handler = buildCreateTicketHandler();
