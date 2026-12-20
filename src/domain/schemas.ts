import { z } from 'zod';
import { BadRequestError } from './errors';
import { isValidTicketCode, normalizeTicketCode } from './ticket-code';
import { TICKET_STATUSES } from './ticket-status';

export const createTicketSchema = z.strictObject({
  deviceModel: z.string().trim().min(2).max(120),
  issueDescription: z.string().trim().min(5).max(1000),
  customerName: z.string().trim().min(2).max(120),
  customerContact: z.string().trim().min(5).max(160),
  idempotencyKey: z
    .string()
    .trim()
    .min(8)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/),
});

export const ticketCodeParamSchema = z
  .string()
  .transform(normalizeTicketCode)
  .refine(isValidTicketCode, { error: 'Invalid ticket code format (expected UF-XXXX)' });

export const ticketIdParamSchema = z.uuid({ error: 'Invalid ticketId (expected UUID)' });

export const listTicketsQuerySchema = z.strictObject({
  status: z.enum(TICKET_STATUSES),
  limit: z
    .union([
      z.number(),
      z.string().trim().regex(/^\d+$/, { error: 'limit must be an integer' }).transform(Number),
    ])
    .pipe(z.int().min(1).max(100))
    .optional()
    .default(20),
  nextToken: z.string().trim().min(1).max(1024).optional(),
});

export const updateTicketStatusSchema = z
  .strictObject({
    toStatus: z.enum(TICKET_STATUSES),
    note: z.string().trim().max(500).optional(),
    actor: z.string().trim().min(1).max(80).optional().default('technician'),
  })
  .superRefine((value, ctx) => {
    if (value.toStatus === 'CANCELLED' && !value.note) {
      ctx.addIssue({
        code: 'custom',
        path: ['note'],
        message: 'note is required when cancelling a ticket',
      });
    }
  });

export type CreateTicketInput = z.infer<typeof createTicketSchema>;
export type ListTicketsQuery = z.infer<typeof listTicketsQuerySchema>;
export type UpdateTicketStatusInput = z.infer<typeof updateTicketStatusSchema>;

export function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);

  if (!result.success) {
    throw new BadRequestError('Request validation failed', {
      code: 'VALIDATION_ERROR',
      details: z.flattenError(result.error),
    });
  }

  return result.data;
}
