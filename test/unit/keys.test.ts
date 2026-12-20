import {
  NOTIFICATION_TTL_SECONDS,
  idempotencyKey,
  notificationKey,
  publicLookupKey,
  statusGsiKey,
  ticketEventKey,
  ticketEventsPrefix,
  ticketMetadataKey,
} from '../../src/repositories/keys';

describe('Single-Table key builders (README entity table)', () => {
  it('matches the README.md entity table character by character', () => {
    expect(ticketMetadataKey('t-123')).toEqual({ PK: 'TICKET#t-123', SK: 'METADATA' });
    expect(publicLookupKey('UF-8K2P')).toEqual({ PK: 'CODE#UF-8K2P', SK: 'LOOKUP' });
    expect(ticketEventKey('t-123', '2026-12-20T10:15:30.000Z', 'e-456')).toEqual({
      PK: 'TICKET#t-123',
      SK: 'EVENT#2026-12-20T10:15:30.000Z#e-456',
    });
    expect(ticketEventsPrefix()).toBe('EVENT#');
    expect(idempotencyKey('req-key-1')).toEqual({ PK: 'IDEMP#req-key-1', SK: 'REQUEST' });
    expect(notificationKey('t-123', 'e-456')).toEqual({
      PK: 'TICKET#t-123',
      SK: 'NOTIF#e-456',
    });
  });

  it('orders ticket events lexicographically by ISO date then eventId', () => {
    const laterDate = ticketEventKey('t-1', '2026-01-02T00:00:00.000Z', 'aaa');
    const sameDateEarlyId = ticketEventKey('t-1', '2026-01-01T00:00:00.000Z', 'aaa');
    const sameDateLateId = ticketEventKey('t-1', '2026-01-01T00:00:00.000Z', 'bbb');

    expect(sameDateEarlyId.SK < laterDate.SK).toBe(true);
    expect(sameDateEarlyId.SK < sameDateLateId.SK).toBe(true);
    expect(sameDateLateId.SK < laterDate.SK).toBe(true);
  });

  it('builds the GSI1 key as STATUS#<status> / <updatedAt>#<ticketId>', () => {
    expect(statusGsiKey('IN_REPAIR', '2026-12-20T10:15:30.000Z', 't-123')).toEqual({
      GSI1PK: 'STATUS#IN_REPAIR',
      GSI1SK: '2026-12-20T10:15:30.000Z#t-123',
    });
  });

  it('defines NOTIFICATION_TTL_SECONDS as exactly 30 days', () => {
    expect(NOTIFICATION_TTL_SECONDS).toBe(2_592_000);
    expect(NOTIFICATION_TTL_SECONDS).toBe(30 * 86_400);
  });
});
