import { randomUUID } from 'node:crypto';
import {
  ConflictError,
  computeCreateTicketHash,
  computeTtlEpoch,
  createTicketSchema,
  generateTicketCode,
  parseOrThrow,
} from '../domain';
import type { TicketEventPublisher } from '../repositories/event-publisher';
import {
  idempotencyKey,
  publicLookupKey,
  statusGsiKey,
  ticketEventKey,
  ticketMetadataKey,
} from '../repositories/keys';
import type {
  CreateTransactionResult,
  CreateTicketTransactionInput,
} from '../repositories/ticket-write-repository';
import type {
  IdempotencyRecord,
  PublicLookupRecord,
  TicketCreatedEvent,
  TicketHistoryEventRecord,
  TicketRecord,
} from '../repositories/types';

export interface CreateTicketServiceDeps {
  readRepo: {
    getIdempotencyRecord(key: string): Promise<IdempotencyRecord | null>;
    getTicketById(ticketId: string): Promise<TicketRecord | null>;
  };
  writeRepo: {
    createTicketTransaction(input: CreateTicketTransactionInput): Promise<CreateTransactionResult>;
  };
  eventPublisher: TicketEventPublisher;
  now?: () => Date;
  generateId?: () => string;
  generateCode?: () => string;
}

export interface CreateTicketResult {
  ticket: TicketRecord;
  idempotentReplay: boolean;
}

const MAX_CODE_ATTEMPTS = 3;

async function resolveExistingRecord(
  deps: CreateTicketServiceDeps,
  record: IdempotencyRecord,
  requestHash: string,
): Promise<CreateTicketResult> {
  if (record.requestHash !== requestHash) {
    throw new ConflictError('Idempotency key already used with a different payload', {
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  }

  const ticket = await deps.readRepo.getTicketById(record.ticketId);

  if (!ticket) {
    throw new Error(`Idempotency record references missing ticket ${record.ticketId}`);
  }

  return { ticket, idempotentReplay: true };
}

export async function createTicket(
  deps: CreateTicketServiceDeps,
  rawInput: unknown,
  correlationId: string,
): Promise<CreateTicketResult> {
  const input = parseOrThrow(createTicketSchema, rawInput);
  const requestHash = computeCreateTicketHash(input);

  const existing = await deps.readRepo.getIdempotencyRecord(input.idempotencyKey);
  if (existing) {
    return resolveExistingRecord(deps, existing, requestHash);
  }

  const now = deps.now?.() ?? new Date();
  const isoDate = now.toISOString();
  const ticketId = deps.generateId?.() ?? randomUUID();
  const eventId = deps.generateId?.() ?? randomUUID();
  const ttl = computeTtlEpoch(Math.floor(now.getTime() / 1000));

  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    const ticketCode = deps.generateCode?.() ?? generateTicketCode();
    const gsi1 = statusGsiKey('RECEIVED', isoDate, ticketId);

    const transactionInput: CreateTicketTransactionInput = {
      ticket: {
        ...ticketMetadataKey(ticketId),
        GSI1PK: gsi1.GSI1PK,
        GSI1SK: gsi1.GSI1SK,
        ticketId,
        ticketCode,
        status: 'RECEIVED',
        deviceModel: input.deviceModel,
        issueDescription: input.issueDescription,
        customerName: input.customerName,
        customerContact: input.customerContact,
        createdAt: isoDate,
        updatedAt: isoDate,
      },
      lookup: {
        ...publicLookupKey(ticketCode),
        ticketId,
        ticketCode,
        deviceModel: input.deviceModel,
        status: 'RECEIVED',
        updatedAt: isoDate,
      } satisfies PublicLookupRecord,
      event: {
        ...ticketEventKey(ticketId, isoDate, eventId),
        eventId,
        fromStatus: null,
        toStatus: 'RECEIVED',
        actor: 'system',
        createdAt: isoDate,
      } satisfies TicketHistoryEventRecord,
      idempotency: {
        ...idempotencyKey(input.idempotencyKey),
        requestHash,
        ticketId,
        ticketCode,
        createdAt: isoDate,
        ttl,
      } satisfies IdempotencyRecord,
    };

    const result = await deps.writeRepo.createTicketTransaction(transactionInput);

    if (result.outcome === 'created') {
      const domainEvent: TicketCreatedEvent = {
        eventId,
        eventType: 'TicketCreated',
        ticketId,
        ticketCode,
        deviceModel: input.deviceModel,
        status: 'RECEIVED',
        occurredAt: isoDate,
        correlationId,
      };
      await deps.eventPublisher.publish(domainEvent);

      return { ticket: transactionInput.ticket, idempotentReplay: false };
    }

    if (result.outcome === 'code_collision') {
      continue;
    }

    const raced = await deps.readRepo.getIdempotencyRecord(input.idempotencyKey);
    if (!raced) {
      continue;
    }

    return resolveExistingRecord(deps, raced, requestHash);
  }

  throw new ConflictError('Could not generate a unique ticket code after 3 attempts', {
    code: 'CODE_GENERATION_FAILED',
  });
}
