import { createHash } from 'node:crypto';
import type { CreateTicketInput } from './schemas';

export const DEFAULT_IDEMPOTENCY_TTL_SECONDS = 86_400;

export function computeCreateTicketHash(input: CreateTicketInput): string {
  const payload = JSON.stringify([
    input.deviceModel,
    input.issueDescription,
    input.customerName,
    input.customerContact,
  ]);

  return createHash('sha256').update(payload).digest('hex');
}

export function computeTtlEpoch(
  nowSeconds: number,
  ttlSeconds: number = DEFAULT_IDEMPOTENCY_TTL_SECONDS,
): number {
  return Math.floor(nowSeconds + ttlSeconds);
}
