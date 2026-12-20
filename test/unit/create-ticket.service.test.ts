import {
  computeCreateTicketHash,
  ConflictError,
  createTicketSchema,
  parseOrThrow,
} from '../../src/domain';
import type {
  CreateTicketTransactionInput,
  CreateTransactionResult,
} from '../../src/repositories/ticket-write-repository';
import type {
  IdempotencyRecord,
  TicketDomainEvent,
  TicketRecord,
} from '../../src/repositories/types';
import { createTicket } from '../../src/services/create-ticket';

const FIXED_NOW = new Date('2026-12-20T10:00:00.000Z');
const rawInput = {
  deviceModel: 'iPhone 15',
  issueDescription: 'No enciende',
  customerName: 'Ana Pérez',
  customerContact: 'ana@example.com',
  idempotencyKey: 'req-key-0001',
};
const parsedInput = parseOrThrow(createTicketSchema, rawInput);
const requestHash = computeCreateTicketHash(parsedInput);

interface Fakes {
  deps: Parameters<typeof createTicket>[0];
  idempotencyStore: Map<string, IdempotencyRecord>;
  ticketStore: Map<string, TicketRecord>;
  published: TicketDomainEvent[];
  transactions: CreateTicketTransactionInput[];
  outcomes: CreateTransactionResult[];
  codes: string[];
}

function makeTicketRecord(ticketId: string, ticketCode: string): TicketRecord {
  return {
    PK: `TICKET#${ticketId}`,
    SK: 'METADATA',
    GSI1PK: 'STATUS#RECEIVED',
    GSI1SK: `2026-12-20T10:00:00.000Z#${ticketId}`,
    ticketId,
    ticketCode,
    status: 'RECEIVED',
    deviceModel: 'iPhone 15',
    issueDescription: 'No enciende',
    customerName: 'Ana Pérez',
    customerContact: 'ana@example.com',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
  };
}

function makeFakes(): Fakes {
  const idempotencyStore = new Map<string, IdempotencyRecord>();
  const ticketStore = new Map<string, TicketRecord>();
  const published: TicketDomainEvent[] = [];
  const transactions: CreateTicketTransactionInput[] = [];
  const outcomes: CreateTransactionResult[] = [];
  const codes: string[] = [];
  let idCounter = 0;

  const deps: Fakes['deps'] = {
    readRepo: {
      getIdempotencyRecord: async (key: string) => idempotencyStore.get(`IDEMP#${key}`) ?? null,
      getTicketById: async (ticketId: string) => ticketStore.get(ticketId) ?? null,
    },
    writeRepo: {
      createTicketTransaction: async (input: CreateTicketTransactionInput) => {
        transactions.push(input);
        const outcome = outcomes.shift() ?? { outcome: 'created' };
        if (outcome.outcome === 'created') {
          ticketStore.set(input.ticket.ticketId, input.ticket);
          idempotencyStore.set(input.idempotency.PK, input.idempotency);
        }
        return outcome;
      },
    },
    eventPublisher: {
      publish: async (event: TicketDomainEvent) => {
        published.push(event);
      },
    },
    now: () => FIXED_NOW,
    generateId: () => `id-${++idCounter}`,
    generateCode: () => codes.shift() ?? 'UF-DEF1',
  };

  return { deps, idempotencyStore, ticketStore, published, transactions, outcomes, codes };
}

function seedExisting(fakes: Fakes, hash = requestHash): void {
  fakes.idempotencyStore.set(`IDEMP#${parsedInput.idempotencyKey}`, {
    PK: `IDEMP#${parsedInput.idempotencyKey}`,
    SK: 'REQUEST',
    requestHash: hash,
    ticketId: 't-existing',
    ticketCode: 'UF-EXIST',
    createdAt: FIXED_NOW.toISOString(),
    ttl: 1_766_288_400,
  });
  fakes.ticketStore.set('t-existing', makeTicketRecord('t-existing', 'UF-EXIST'));
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error('Expected the promise to reject');
}

describe('createTicket service', () => {
  it('creates a RECEIVED ticket in one transaction, publishes TicketCreated and returns idempotentReplay false', async () => {
    const fakes = makeFakes();

    const result = await createTicket(fakes.deps, rawInput, 'corr-1');

    expect(result.idempotentReplay).toBe(false);
    expect(result.ticket.status).toBe('RECEIVED');
    expect(result.ticket.ticketId).toBe('id-1');
    expect(result.ticket.ticketCode).toBe('UF-DEF1');
    expect(result.ticket.PK).toBe('TICKET#id-1');
    expect(result.ticket.SK).toBe('METADATA');
    expect(result.ticket.GSI1PK).toBe('STATUS#RECEIVED');
    expect(fakes.transactions).toHaveLength(1);
    expect(fakes.transactions[0]?.event.fromStatus).toBeNull();
    expect(fakes.transactions[0]?.event.toStatus).toBe('RECEIVED');
    expect(fakes.published).toHaveLength(1);
    expect(fakes.published[0]).toEqual({
      eventId: 'id-2',
      eventType: 'TicketCreated',
      ticketId: 'id-1',
      ticketCode: 'UF-DEF1',
      deviceModel: 'iPhone 15',
      status: 'RECEIVED',
      occurredAt: '2026-12-20T10:00:00.000Z',
      correlationId: 'corr-1',
    });
  });

  it('replays an existing idempotent request without publishing or writing', async () => {
    const fakes = makeFakes();
    seedExisting(fakes);

    const result = await createTicket(fakes.deps, rawInput, 'corr-2');

    expect(result.idempotentReplay).toBe(true);
    expect(result.ticket.ticketId).toBe('t-existing');
    expect(fakes.transactions).toHaveLength(0);
    expect(fakes.published).toHaveLength(0);
  });

  it('resolves an idempotency_conflict race into a replay without publishing', async () => {
    const fakes = makeFakes();
    fakes.outcomes.push({ outcome: 'idempotency_conflict' });
    seedExisting(fakes);

    const result = await createTicket(fakes.deps, rawInput, 'corr-3');

    expect(result.idempotentReplay).toBe(true);
    expect(result.ticket.ticketId).toBe('t-existing');
    expect(fakes.published).toHaveLength(0);
  });

  it('throws IDEMPOTENCY_KEY_REUSED when the same key carries a different payload', async () => {
    const fakes = makeFakes();
    seedExisting(fakes, 'a-different-hash');

    const error = await captureError(createTicket(fakes.deps, rawInput, 'corr-4'));

    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(fakes.transactions).toHaveLength(0);
    expect(fakes.published).toHaveLength(0);
  });

  it('retries on code_collision with a new code and succeeds', async () => {
    const fakes = makeFakes();
    fakes.outcomes.push(
      { outcome: 'code_collision' },
      { outcome: 'code_collision' },
      { outcome: 'created' },
    );
    fakes.codes.push('UF-COLL', 'UF-COLL', 'UF-FREE');

    const result = await createTicket(fakes.deps, rawInput, 'corr-5');

    expect(result.idempotentReplay).toBe(false);
    expect(result.ticket.ticketCode).toBe('UF-FREE');
    expect(fakes.transactions).toHaveLength(3);
    expect(fakes.transactions[0]?.ticket.ticketId).toBe(fakes.transactions[2]?.ticket.ticketId);
    expect(fakes.published).toHaveLength(1);
  });

  it('throws CODE_GENERATION_FAILED after three consecutive code collisions', async () => {
    const fakes = makeFakes();
    fakes.outcomes.push(
      { outcome: 'code_collision' },
      { outcome: 'code_collision' },
      { outcome: 'code_collision' },
    );
    fakes.codes.push('UF-COLL', 'UF-COLL', 'UF-COLL');

    const error = await captureError(createTicket(fakes.deps, rawInput, 'corr-6'));

    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).code).toBe('CODE_GENERATION_FAILED');
    expect(fakes.transactions).toHaveLength(3);
    expect(fakes.published).toHaveLength(0);
  });
});
