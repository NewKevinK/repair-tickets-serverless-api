import { z } from 'zod';
import { BadRequestError } from '../../src/domain/errors';
import {
  createTicketSchema,
  listTicketsQuerySchema,
  parseOrThrow,
  ticketCodeParamSchema,
  ticketIdParamSchema,
  updateTicketStatusSchema,
} from '../../src/domain/schemas';

const validCreateInput = {
  deviceModel: '  iPhone 15 Pro ',
  issueDescription: 'The screen does not turn on at all',
  customerName: 'Ada Lovelace',
  customerContact: 'ada@example.com',
  idempotencyKey: 'req-2026:abc.123',
};

const validUuid = '550e8400-e29b-41d4-a716-446655440000';

const createAccepted = (input: unknown) => createTicketSchema.safeParse(input).success;
const listQueryAccepted = (input: unknown) => listTicketsQuerySchema.safeParse(input).success;
const updateStatusAccepted = (input: unknown) => updateTicketStatusSchema.safeParse(input).success;

const captureError = (fn: () => void): unknown => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('domain validation schemas', () => {
  it('trims valid create payloads and rejects extras, blanks and bad keys', () => {
    const result = createTicketSchema.safeParse(validCreateInput);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.deviceModel).toBe('iPhone 15 Pro');
      expect(result.data.issueDescription).toBe('The screen does not turn on at all');
      expect(result.data.customerName).toBe('Ada Lovelace');
      expect(result.data.customerContact).toBe('ada@example.com');
      expect(result.data.idempotencyKey).toBe('req-2026:abc.123');
    }

    expect(createAccepted({ ...validCreateInput, extraField: 'x' })).toBe(false);
    expect(createAccepted({ ...validCreateInput, deviceModel: '   ' })).toBe(false);
    expect(createAccepted({ ...validCreateInput, issueDescription: 'shr' })).toBe(false);
    expect(createAccepted({ ...validCreateInput, idempotencyKey: 'bad key!' })).toBe(false);
  });

  it('normalizes ticket codes and validates ticket ids', () => {
    expect(ticketCodeParamSchema.parse(' uf-8k2p ')).toBe('UF-8K2P');
    expect(ticketCodeParamSchema.safeParse('UF-8K2').success).toBe(false);
    expect(ticketCodeParamSchema.safeParse('UF-0IO1').success).toBe(false);
    expect(ticketCodeParamSchema.safeParse('nota-un-code').success).toBe(false);

    expect(ticketIdParamSchema.parse(validUuid)).toBe(validUuid);
    expect(ticketIdParamSchema.safeParse('11111111-1111-1111-1111-111111111111').success).toBe(
      false,
    );
    expect(ticketIdParamSchema.safeParse('free text').success).toBe(false);
  });

  it('applies list query defaults, string coercion and bounds', () => {
    expect(listTicketsQuerySchema.parse({ status: 'RECEIVED' })).toEqual({
      status: 'RECEIVED',
      limit: 20,
    });
    expect(listTicketsQuerySchema.parse({ status: 'IN_REPAIR', limit: '15' }).limit).toBe(15);
    expect(listTicketsQuerySchema.parse({ status: 'READY', limit: 50 }).limit).toBe(50);
    expect(listTicketsQuerySchema.parse({ status: 'READY', limit: 100 }).limit).toBe(100);

    expect(listQueryAccepted({ status: 'NOT_A_STATUS' })).toBe(false);
    expect(listQueryAccepted({ status: 'RECEIVED', limit: 0 })).toBe(false);
    expect(listQueryAccepted({ status: 'RECEIVED', limit: 101 })).toBe(false);
    expect(listQueryAccepted({ status: 'RECEIVED', limit: '12.5' })).toBe(false);
    expect(listQueryAccepted({ status: 'RECEIVED', limit: '' })).toBe(false);
  });

  it('enforces the cancellation note and the parseOrThrow contract', () => {
    expect(updateStatusAccepted({ toStatus: 'CANCELLED' })).toBe(false);
    expect(updateStatusAccepted({ toStatus: 'CANCELLED', note: '   ' })).toBe(false);
    expect(updateStatusAccepted({ toStatus: 'CANCELLED', note: 'customer request' })).toBe(true);
    expect(updateStatusAccepted({ toStatus: 'IN_REPAIR' })).toBe(true);
    expect(updateTicketStatusSchema.parse({ toStatus: 'IN_REPAIR' })).toEqual({
      toStatus: 'IN_REPAIR',
      actor: 'technician',
    });

    expect(parseOrThrow(ticketIdParamSchema, validUuid)).toBe(validUuid);

    const result = createTicketSchema.safeParse({ deviceModel: '' });
    expect(result.success).toBe(false);
    if (!result.success) {
      const error = captureError(() => parseOrThrow(createTicketSchema, { deviceModel: '' }));
      expect(error).toBeInstanceOf(BadRequestError);
      expect(error).toHaveProperty('code', 'VALIDATION_ERROR');
      expect(error).toHaveProperty('details', z.flattenError(result.error));
    }
  });
});
