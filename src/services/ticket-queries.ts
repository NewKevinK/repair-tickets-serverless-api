import {
  NotFoundError,
  listTicketsQuerySchema,
  parseOrThrow,
  ticketCodeParamSchema,
  ticketIdParamSchema,
} from '../domain';
import { decodeCursor, encodeCursor } from '../lib/http';
import type { ListTicketsParams, TicketPage } from '../repositories/ticket-read-repository';
import type {
  PublicLookupRecord,
  PublicTicketView,
  TicketHistoryEventRecord,
  TicketRecord,
} from '../repositories/types';

export interface TicketQueriesDeps {
  readRepo: {
    getPublicTicketByCode(ticketCode: string): Promise<PublicLookupRecord | null>;
    listTicketsByStatus(params: ListTicketsParams): Promise<TicketPage>;
    getTicketById(ticketId: string): Promise<TicketRecord | null>;
    listTicketEvents(ticketId: string): Promise<TicketHistoryEventRecord[]>;
  };
}

export interface TicketListResult {
  items: TicketRecord[];
  nextToken?: string;
}

export interface TicketEventsResult {
  ticketId: string;
  events: TicketHistoryEventRecord[];
}

export async function getPublicTicketByCode(
  deps: TicketQueriesDeps,
  rawCode: unknown,
): Promise<PublicTicketView> {
  const ticketCode = parseOrThrow(ticketCodeParamSchema, rawCode);
  const record = await deps.readRepo.getPublicTicketByCode(ticketCode);

  if (!record) {
    throw new NotFoundError('Ticket not found', { code: 'TICKET_NOT_FOUND' });
  }

  return {
    ticketCode: record.ticketCode,
    deviceModel: record.deviceModel,
    status: record.status,
    updatedAt: record.updatedAt,
  };
}

export async function listTicketsByStatus(
  deps: TicketQueriesDeps,
  rawQuery: unknown,
): Promise<TicketListResult> {
  const query = parseOrThrow(listTicketsQuerySchema, rawQuery);
  const exclusiveStartKey = query.nextToken ? decodeCursor(query.nextToken) : undefined;

  const params: ListTicketsParams = {
    status: query.status,
    limit: query.limit,
    ...(exclusiveStartKey ? { exclusiveStartKey } : {}),
  };

  const page = await deps.readRepo.listTicketsByStatus(params);

  return {
    items: page.items,
    ...(page.lastEvaluatedKey ? { nextToken: encodeCursor(page.lastEvaluatedKey) } : {}),
  };
}

export async function getTicketEvents(
  deps: TicketQueriesDeps,
  rawTicketId: unknown,
): Promise<TicketEventsResult> {
  const ticketId = parseOrThrow(ticketIdParamSchema, rawTicketId);
  const ticket = await deps.readRepo.getTicketById(ticketId);

  if (!ticket) {
    throw new NotFoundError('Ticket not found', { code: 'TICKET_NOT_FOUND' });
  }

  const events = await deps.readRepo.listTicketEvents(ticketId);

  return { ticketId, events };
}
