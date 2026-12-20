import type { TicketStatus } from '../domain';

export interface TicketRecord {
  PK: string;
  SK: string;
  GSI1PK: string;
  GSI1SK: string;
  ticketId: string;
  ticketCode: string;
  status: TicketStatus;
  deviceModel: string;
  issueDescription: string;
  customerName: string;
  customerContact: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicTicketView {
  ticketCode: string;
  deviceModel: string;
  status: TicketStatus;
  updatedAt: string;
}

export interface PublicLookupRecord extends PublicTicketView {
  PK: string;
  SK: string;
  ticketId: string;
}

export interface TicketHistoryEventRecord {
  PK: string;
  SK: string;
  eventId: string;
  fromStatus: TicketStatus | null;
  toStatus: TicketStatus;
  note?: string;
  actor: string;
  createdAt: string;
}

export interface IdempotencyRecord {
  PK: string;
  SK: string;
  requestHash: string;
  ticketId: string;
  ticketCode: string;
  createdAt: string;
  ttl: number;
}

export interface NotificationRecord {
  PK: string;
  SK: string;
  eventId: string;
  eventType: TicketDomainEvent['eventType'];
  processedAt: string;
  ttl: number;
}

export interface TicketCreatedEvent {
  eventId: string;
  eventType: 'TicketCreated';
  ticketId: string;
  ticketCode: string;
  deviceModel: string;
  status: 'RECEIVED';
  occurredAt: string;
  correlationId: string;
}

export interface TicketStatusChangedEvent {
  eventId: string;
  eventType: 'TicketStatusChanged';
  ticketId: string;
  ticketCode: string;
  fromStatus: TicketStatus;
  toStatus: TicketStatus;
  note?: string;
  occurredAt: string;
  correlationId: string;
}

export type TicketDomainEvent = TicketCreatedEvent | TicketStatusChangedEvent;
