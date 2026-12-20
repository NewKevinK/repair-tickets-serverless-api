import { ConflictError, NotFoundError } from '../../src/domain';
import type {
  UpdateStatusResult,
  UpdateTicketStatusTransactionInput,
} from '../../src/repositories/ticket-write-repository';
import type { TicketDomainEvent, TicketRecord } from '../../src/repositories/types';
import { updateTicketStatus } from '../../src/services/update-ticket-status';

const TICKET_ID = '550e8400-e29b-41d4-a716-446655440000';
const FIXED_NOW = new Date('2026-12-20T11:00:00.000Z');

function makeTicket(status: TicketRecord['status']): TicketRecord {
  return {
    PK: `TICKET#${TICKET_ID}`,
    SK: 'METADATA',
    GSI1PK: `STATUS#${status}`,
    GSI1SK: `2026-12-20T10:00:00.000Z#${TICKET_ID}`,
    ticketId: TICKET_ID,
    ticketCode: 'UF-8K2P',
    status,
    deviceModel: 'iPhone 15',
    issueDescription: 'No enciende',
    customerName: 'Ana Pérez',
    customerContact: 'ana@example.com',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
  };
}

interface UpdateFakes {
  deps: Parameters<typeof updateTicketStatus>[0];
  state: { metadata: TicketRecord | null };
  transactions: UpdateTicketStatusTransactionInput[];
  published: TicketDomainEvent[];
  results: UpdateStatusResult[];
}

function makeFakes(): UpdateFakes {
  const state: { metadata: TicketRecord | null } = { metadata: makeTicket('RECEIVED') };
  const transactions: UpdateTicketStatusTransactionInput[] = [];
  const published: TicketDomainEvent[] = [];
  const results: UpdateStatusResult[] = [];
  let idCounter = 0;

  const deps: UpdateFakes['deps'] = {
    readRepo: {
      getTicketById: async () => state.metadata,
    },
    writeRepo: {
      updateTicketStatusTransaction: async (input: UpdateTicketStatusTransactionInput) => {
        transactions.push(input);
        return results.shift() ?? { outcome: 'updated' };
      },
    },
    eventPublisher: {
      publish: async (event: TicketDomainEvent) => {
        published.push(event);
      },
    },
    now: () => FIXED_NOW,
    generateId: () => `evt-${++idCounter}`,
  };

  return { deps, state, transactions, published, results };
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error('Expected the promise to reject');
}

describe('updateTicketStatus service', () => {
  it('applies a valid transition, passes expectedStatus and publishes TicketStatusChanged', async () => {
    const fakes = makeFakes();

    const result = await updateTicketStatus(
      fakes.deps,
      TICKET_ID,
      { toStatus: 'IN_DIAGNOSIS', actor: 'technician-1' },
      'corr-1',
    );

    expect(fakes.transactions).toHaveLength(1);
    const transaction = fakes.transactions[0];
    expect(transaction?.ticketId).toBe(TICKET_ID);
    expect(transaction?.ticketCode).toBe('UF-8K2P');
    expect(transaction?.expectedStatus).toBe('RECEIVED');
    expect(transaction?.toStatus).toBe('IN_DIAGNOSIS');
    expect(transaction?.updatedAt).toBe('2026-12-20T11:00:00.000Z');
    expect(transaction?.event.fromStatus).toBe('RECEIVED');
    expect(transaction?.event.toStatus).toBe('IN_DIAGNOSIS');
    expect(transaction?.event.actor).toBe('technician-1');
    expect(transaction?.event.eventId).toBe('evt-1');

    expect(result.ticket.status).toBe('IN_DIAGNOSIS');
    expect(result.ticket.updatedAt).toBe('2026-12-20T11:00:00.000Z');
    expect(result.ticket.GSI1PK).toBe('STATUS#IN_DIAGNOSIS');
    expect(result.ticket.GSI1SK).toBe(
      '2026-12-20T11:00:00.000Z#550e8400-e29b-41d4-a716-446655440000',
    );

    expect(fakes.published).toHaveLength(1);
    expect(fakes.published[0]).toEqual({
      eventId: 'evt-1',
      eventType: 'TicketStatusChanged',
      ticketId: TICKET_ID,
      ticketCode: 'UF-8K2P',
      fromStatus: 'RECEIVED',
      toStatus: 'IN_DIAGNOSIS',
      occurredAt: '2026-12-20T11:00:00.000Z',
      correlationId: 'corr-1',
    });
    expect(result.event.eventId).toBe('evt-1');
  });

  it('throws NotFoundError TICKET_NOT_FOUND without writing or publishing', async () => {
    const fakes = makeFakes();
    fakes.state.metadata = null;

    const error = await captureError(
      updateTicketStatus(fakes.deps, TICKET_ID, { toStatus: 'IN_DIAGNOSIS' }, 'corr-2'),
    );

    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).code).toBe('TICKET_NOT_FOUND');
    expect(fakes.transactions).toHaveLength(0);
    expect(fakes.published).toHaveLength(0);
  });

  it('throws ConflictError INVALID_STATUS_TRANSITION for RECEIVED -> READY without touching the write repo', async () => {
    const fakes = makeFakes();

    const error = await captureError(
      updateTicketStatus(fakes.deps, TICKET_ID, { toStatus: 'READY' }, 'corr-3'),
    );

    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).code).toBe('INVALID_STATUS_TRANSITION');
    expect(fakes.transactions).toHaveLength(0);
    expect(fakes.published).toHaveLength(0);
  });

  it('throws ConflictError CONCURRENT_UPDATE without publishing when the optimistic lock fails', async () => {
    const fakes = makeFakes();
    fakes.results.push({ outcome: 'concurrent_update' });

    const error = await captureError(
      updateTicketStatus(fakes.deps, TICKET_ID, { toStatus: 'IN_DIAGNOSIS' }, 'corr-4'),
    );

    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).code).toBe('CONCURRENT_UPDATE');
    expect(fakes.transactions).toHaveLength(1);
    expect(fakes.published).toHaveLength(0);
  });
});
