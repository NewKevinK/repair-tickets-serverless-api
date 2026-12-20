import { randomUUID } from 'node:crypto';
import {
  ConflictError,
  NotFoundError,
  assertValidTransition,
  parseOrThrow,
  ticketIdParamSchema,
  updateTicketStatusSchema,
} from '../domain';
import type { TicketEventPublisher } from '../repositories/event-publisher';
import { statusGsiKey, ticketEventKey } from '../repositories/keys';
import type {
  TicketStatusChangedEvent,
  TicketHistoryEventRecord,
  TicketRecord,
} from '../repositories/types';
import type {
  UpdateStatusResult,
  UpdateTicketStatusTransactionInput,
} from '../repositories/ticket-write-repository';

export interface UpdateTicketStatusServiceDeps {
  readRepo: {
    getTicketById(ticketId: string): Promise<TicketRecord | null>;
  };
  writeRepo: {
    updateTicketStatusTransaction(
      input: UpdateTicketStatusTransactionInput,
    ): Promise<UpdateStatusResult>;
  };
  eventPublisher: TicketEventPublisher;
  now?: () => Date;
  generateId?: () => string;
}

export interface UpdateTicketStatusResult {
  ticket: TicketRecord;
  event: TicketHistoryEventRecord;
}

export async function updateTicketStatus(
  deps: UpdateTicketStatusServiceDeps,
  rawTicketId: unknown,
  rawBody: unknown,
  correlationId: string,
): Promise<UpdateTicketStatusResult> {
  const ticketId = parseOrThrow(ticketIdParamSchema, rawTicketId);
  const input = parseOrThrow(updateTicketStatusSchema, rawBody);

  const current = await deps.readRepo.getTicketById(ticketId);
  if (!current) {
    throw new NotFoundError('Ticket not found', { code: 'TICKET_NOT_FOUND' });
  }

  assertValidTransition(current.status, input.toStatus, input.note);

  const now = deps.now?.() ?? new Date();
  const isoDate = now.toISOString();
  const eventId = deps.generateId?.() ?? randomUUID();
  const gsi1 = statusGsiKey(input.toStatus, isoDate, ticketId);

  const historyEvent: TicketHistoryEventRecord = {
    ...ticketEventKey(ticketId, isoDate, eventId),
    eventId,
    fromStatus: current.status,
    toStatus: input.toStatus,
    ...(input.note !== undefined ? { note: input.note } : {}),
    actor: input.actor,
    createdAt: isoDate,
  };

  const result = await deps.writeRepo.updateTicketStatusTransaction({
    ticketId,
    ticketCode: current.ticketCode,
    expectedStatus: current.status,
    toStatus: input.toStatus,
    updatedAt: isoDate,
    event: historyEvent,
  });

  if (result.outcome === 'concurrent_update') {
    throw new ConflictError('Ticket status was modified concurrently', {
      code: 'CONCURRENT_UPDATE',
    });
  }

  const domainEvent: TicketStatusChangedEvent = {
    eventId,
    eventType: 'TicketStatusChanged',
    ticketId,
    ticketCode: current.ticketCode,
    fromStatus: current.status,
    toStatus: input.toStatus,
    ...(input.note !== undefined ? { note: input.note } : {}),
    occurredAt: isoDate,
    correlationId,
  };
  await deps.eventPublisher.publish(domainEvent);

  const updatedTicket: TicketRecord = {
    ...current,
    status: input.toStatus,
    updatedAt: isoDate,
    GSI1PK: gsi1.GSI1PK,
    GSI1SK: gsi1.GSI1SK,
  };

  return { ticket: updatedTicket, event: historyEvent };
}
