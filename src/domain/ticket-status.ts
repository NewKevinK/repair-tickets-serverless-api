import { BadRequestError, ConflictError } from './errors';

export const TICKET_STATUSES = [
  'RECEIVED',
  'IN_DIAGNOSIS',
  'WAITING_APPROVAL',
  'WAITING_PARTS',
  'IN_REPAIR',
  'READY',
  'DELIVERED',
  'CANCELLED',
] as const;

export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TERMINAL_STATUSES: ReadonlySet<TicketStatus> = new Set(['DELIVERED', 'CANCELLED']);

export const ALLOWED_TRANSITIONS: Readonly<Record<TicketStatus, readonly TicketStatus[]>> = {
  RECEIVED: ['IN_DIAGNOSIS', 'CANCELLED'],
  IN_DIAGNOSIS: ['WAITING_APPROVAL', 'WAITING_PARTS', 'IN_REPAIR', 'CANCELLED'],
  WAITING_APPROVAL: ['IN_REPAIR', 'WAITING_PARTS', 'CANCELLED'],
  WAITING_PARTS: ['IN_REPAIR', 'WAITING_APPROVAL', 'CANCELLED'],
  IN_REPAIR: ['READY', 'WAITING_PARTS', 'WAITING_APPROVAL', 'CANCELLED'],
  READY: ['DELIVERED', 'CANCELLED'],
  DELIVERED: [],
  CANCELLED: [],
};

export function isTerminalStatus(status: TicketStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function canTransition(from: TicketStatus, to: TicketStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidTransition(from: TicketStatus, to: TicketStatus, note?: string): void {
  if (!canTransition(from, to)) {
    throw new ConflictError('Invalid status transition', {
      code: 'INVALID_STATUS_TRANSITION',
      details: { from, to, allowed: ALLOWED_TRANSITIONS[from] },
    });
  }

  if (to === 'CANCELLED' && (!note || note.trim().length === 0)) {
    throw new BadRequestError('Cancellation note is required', {
      code: 'CANCELLATION_NOTE_REQUIRED',
    });
  }
}
