import {
  BadRequestError,
  DEFAULT_IDEMPOTENCY_TTL_SECONDS,
  canTransition,
  computeCreateTicketHash,
  computeTtlEpoch,
  createTicketSchema,
  isAppError,
  isTerminalStatus,
  normalizeTicketCode,
  parseOrThrow,
} from '../../src/domain';

const baseInput = {
  deviceModel: 'iPhone 15 Pro',
  issueDescription: 'The screen does not turn on at all',
  customerName: 'Ada Lovelace',
  customerContact: 'ada@example.com',
  idempotencyKey: 'req-2026:abc.123',
};

describe('idempotency hash and domain barrel', () => {
  it('produces a stable 64-char lowercase hex hash regardless of key order', () => {
    const hash = computeCreateTicketHash(baseInput);

    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    const reordered = {
      customerContact: 'ada@example.com',
      customerName: 'Ada Lovelace',
      issueDescription: 'The screen does not turn on at all',
      idempotencyKey: 'req-2026:abc.123',
      deviceModel: 'iPhone 15 Pro',
    };
    expect(computeCreateTicketHash(reordered)).toBe(hash);
  });

  it('changes the hash when any business field changes', () => {
    const baseHash = computeCreateTicketHash(baseInput);
    const variants = [
      { ...baseInput, deviceModel: 'Pixel 9' },
      { ...baseInput, issueDescription: 'Battery drains overnight' },
      { ...baseInput, customerName: 'Grace Hopper' },
      { ...baseInput, customerContact: 'grace@example.com' },
    ];

    for (const variant of variants) {
      expect(computeCreateTicketHash(variant)).not.toBe(baseHash);
    }
  });

  it('computes TTL epochs with the 24h default and floor rounding', () => {
    expect(DEFAULT_IDEMPOTENCY_TTL_SECONDS).toBe(86_400);
    expect(computeTtlEpoch(1_700_000_000)).toBe(1_700_086_400);
    expect(computeTtlEpoch(1_700_000_000.75, 100)).toBe(1_700_000_100);
  });

  it('exposes the public domain API through the barrel without AWS dependencies', () => {
    expect(typeof isAppError).toBe('function');
    expect(isAppError(new BadRequestError('x'))).toBe(true);
    expect(normalizeTicketCode(' uf-8k2p ')).toBe('UF-8K2P');
    expect(canTransition('READY', 'DELIVERED')).toBe(true);
    expect(isTerminalStatus('CANCELLED')).toBe(true);
    expect(createTicketSchema.safeParse(baseInput).success).toBe(true);
    expect(typeof parseOrThrow).toBe('function');
    expect(computeTtlEpoch(0)).toBe(DEFAULT_IDEMPOTENCY_TTL_SECONDS);
  });
});
