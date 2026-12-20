import type { TicketStatus } from '../domain';

export const NOTIFICATION_TTL_SECONDS = 30 * 86_400;

export function ticketMetadataKey(ticketId: string): { PK: string; SK: string } {
  return { PK: `TICKET#${ticketId}`, SK: 'METADATA' };
}

export function publicLookupKey(ticketCode: string): { PK: string; SK: string } {
  return { PK: `CODE#${ticketCode}`, SK: 'LOOKUP' };
}

export function ticketEventKey(
  ticketId: string,
  isoDate: string,
  eventId: string,
): { PK: string; SK: string } {
  return { PK: `TICKET#${ticketId}`, SK: `EVENT#${isoDate}#${eventId}` };
}

export function ticketEventsPrefix(): string {
  return 'EVENT#';
}

export function idempotencyKey(key: string): { PK: string; SK: string } {
  return { PK: `IDEMP#${key}`, SK: 'REQUEST' };
}

export function notificationKey(ticketId: string, eventId: string): { PK: string; SK: string } {
  return { PK: `TICKET#${ticketId}`, SK: `NOTIF#${eventId}` };
}

export function statusGsiKey(
  status: TicketStatus,
  updatedAt: string,
  ticketId: string,
): { GSI1PK: string; GSI1SK: string } {
  return { GSI1PK: `STATUS#${status}`, GSI1SK: `${updatedAt}#${ticketId}` };
}
