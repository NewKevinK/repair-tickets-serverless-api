import { BadRequestError, ConflictError } from '../../src/domain/errors';
import {
  ALLOWED_TRANSITIONS,
  TICKET_STATUSES,
  assertValidTransition,
  canTransition,
  isTerminalStatus,
} from '../../src/domain/ticket-status';
import type { TicketStatus } from '../../src/domain/ticket-status';

const EXPECTED_VALID_TRANSITIONS: ReadonlyArray<[TicketStatus, TicketStatus]> = [
  ['RECEIVED', 'IN_DIAGNOSIS'],
  ['RECEIVED', 'CANCELLED'],
  ['IN_DIAGNOSIS', 'WAITING_APPROVAL'],
  ['IN_DIAGNOSIS', 'WAITING_PARTS'],
  ['IN_DIAGNOSIS', 'IN_REPAIR'],
  ['IN_DIAGNOSIS', 'CANCELLED'],
  ['WAITING_APPROVAL', 'IN_REPAIR'],
  ['WAITING_APPROVAL', 'WAITING_PARTS'],
  ['WAITING_APPROVAL', 'CANCELLED'],
  ['WAITING_PARTS', 'IN_REPAIR'],
  ['WAITING_PARTS', 'WAITING_APPROVAL'],
  ['WAITING_PARTS', 'CANCELLED'],
  ['IN_REPAIR', 'READY'],
  ['IN_REPAIR', 'WAITING_PARTS'],
  ['IN_REPAIR', 'WAITING_APPROVAL'],
  ['IN_REPAIR', 'CANCELLED'],
  ['READY', 'DELIVERED'],
  ['READY', 'CANCELLED'],
];

const validPairs = EXPECTED_VALID_TRANSITIONS;
const validKeys = new Set(validPairs.map(([from, to]) => `${from}->${to}`));
const invalidPairs = TICKET_STATUSES.flatMap((from): [TicketStatus, TicketStatus][] =>
  TICKET_STATUSES.filter((to) => !validKeys.has(`${from}->${to}`)).map((to) => [from, to]),
);

const captureError = (fn: () => void): unknown => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('ticket status state machine', () => {
  it.each(validPairs)('allows the valid transition %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(() => assertValidTransition(from, to, 'transition note')).not.toThrow();
  });

  it.each(invalidPairs)('rejects the invalid transition %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);

    const error = captureError(() => assertValidTransition(from, to));
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toHaveProperty('code', 'INVALID_STATUS_TRANSITION');
    expect(error).toHaveProperty('details', {
      from,
      to,
      allowed: ALLOWED_TRANSITIONS[from],
    });
  });

  it('requires a non-blank note when cancelling', () => {
    for (const note of [undefined, '', '   ']) {
      const error = captureError(() => assertValidTransition('IN_DIAGNOSIS', 'CANCELLED', note));
      expect(error).toBeInstanceOf(BadRequestError);
      expect(error).toHaveProperty('code', 'CANCELLATION_NOTE_REQUIRED');
    }
  });

  it('marks only DELIVERED and CANCELLED as terminal', () => {
    for (const status of TICKET_STATUSES) {
      expect(isTerminalStatus(status)).toBe(status === 'DELIVERED' || status === 'CANCELLED');
    }
  });
});
