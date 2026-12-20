import { NotFoundError } from '../../src/domain';
import { decodeCursor, encodeCursor } from '../../src/lib/http';
import type { ListTicketsParams, TicketPage } from '../../src/repositories/ticket-read-repository';
import type {
  PublicLookupRecord,
  TicketHistoryEventRecord,
  TicketRecord,
} from '../../src/repositories/types';
import {
  getPublicTicketByCode,
  getTicketEvents,
  listTicketsByStatus,
} from '../../src/services/ticket-queries';

const TICKET_ID = '550e8400-e29b-41d4-a716-446655440000';

const lookupRecord = {
  PK: 'CODE#UF-8K2P',
  SK: 'LOOKUP',
  ticketId: TICKET_ID,
  ticketCode: 'UF-8K2P',
  deviceModel: 'iPhone 15',
  status: 'RECEIVED',
  updatedAt: '2026-12-20T10:00:00.000Z',
  issueDescription: 'No enciende',
  customerName: 'Ana Pérez',
  customerContact: 'ana@example.com',
} as PublicLookupRecord;

const metadataRecord: TicketRecord = {
  PK: `TICKET#${TICKET_ID}`,
  SK: 'METADATA',
  GSI1PK: 'STATUS#READY',
  GSI1SK: '2026-12-20T10:00:00.000Z#t-1',
  ticketId: TICKET_ID,
  ticketCode: 'UF-8K2P',
  status: 'READY',
  deviceModel: 'iPhone 15',
  issueDescription: 'No enciende',
  customerName: 'Ana Pérez',
  customerContact: 'ana@example.com',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

const eventRecord: TicketHistoryEventRecord = {
  PK: `TICKET#${TICKET_ID}`,
  SK: 'EVENT#2026-12-20T10:00:00.000Z#e-1',
  eventId: 'e-1',
  fromStatus: null,
  toStatus: 'RECEIVED',
  actor: 'system',
  createdAt: '2026-12-20T10:00:00.000Z',
};

const lastKey = { GSI1PK: 'STATUS#READY', GSI1SK: '2026-12-19T10:00:00.000Z#t-9' };

interface QueryState {
  lookup: PublicLookupRecord | null;
  metadata: TicketRecord | null;
  events: TicketHistoryEventRecord[];
  page: TicketPage;
}

interface QueryFakes {
  deps: Parameters<typeof getPublicTicketByCode>[0];
  state: QueryState;
  lookupCalls: string[];
  listCalls: ListTicketsParams[];
  metadataCalls: string[];
  eventsCalls: string[];
}

function makeFakes(): QueryFakes {
  const state: QueryState = {
    lookup: lookupRecord,
    metadata: metadataRecord,
    events: [eventRecord],
    page: { items: [metadataRecord], lastEvaluatedKey: lastKey },
  };
  const lookupCalls: string[] = [];
  const listCalls: ListTicketsParams[] = [];
  const metadataCalls: string[] = [];
  const eventsCalls: string[] = [];

  const deps: QueryFakes['deps'] = {
    readRepo: {
      getPublicTicketByCode: async (ticketCode: string) => {
        lookupCalls.push(ticketCode);
        return state.lookup;
      },
      listTicketsByStatus: async (params: ListTicketsParams) => {
        listCalls.push(params);
        return state.page;
      },
      getTicketById: async (ticketId: string) => {
        metadataCalls.push(ticketId);
        return state.metadata;
      },
      listTicketEvents: async (ticketId: string) => {
        eventsCalls.push(ticketId);
        return state.events;
      },
    },
  };

  return { deps, state, lookupCalls, listCalls, metadataCalls, eventsCalls };
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error('Expected the promise to reject');
}

describe('getPublicTicketByCode', () => {
  it('normalizes the code, returns only the 4 public keys and 404s when missing', async () => {
    const fakes = makeFakes();

    const view = await getPublicTicketByCode(fakes.deps, ' uf-8k2p ');

    expect(fakes.lookupCalls).toEqual(['UF-8K2P']);
    expect(view).toEqual({
      ticketCode: 'UF-8K2P',
      deviceModel: 'iPhone 15',
      status: 'RECEIVED',
      updatedAt: '2026-12-20T10:00:00.000Z',
    });
    expect(Object.keys(view).sort()).toEqual(['deviceModel', 'status', 'ticketCode', 'updatedAt']);
    expect(JSON.stringify(view)).not.toContain('ana@example.com');
    expect(JSON.stringify(view)).not.toContain(TICKET_ID);

    fakes.state.lookup = null;
    const error = await captureError(getPublicTicketByCode(fakes.deps, 'UF-ABCD'));

    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).statusCode).toBe(404);
    expect((error as NotFoundError).code).toBe('TICKET_NOT_FOUND');
  });
});

describe('listTicketsByStatus', () => {
  it('decodes nextToken, forwards limit and exclusiveStartKey, and encodes lastEvaluatedKey', async () => {
    const fakes = makeFakes();
    const nextToken = encodeCursor(lastKey);

    const page = await listTicketsByStatus(fakes.deps, {
      status: 'READY',
      limit: 5,
      nextToken,
    });

    expect(fakes.listCalls).toEqual([
      { status: 'READY', limit: 5, exclusiveStartKey: decodeCursor(nextToken) },
    ]);
    expect(page.items).toEqual([metadataRecord]);
    expect(page.nextToken).toBe(nextToken);
    expect(decodeCursor(page.nextToken ?? '')).toEqual(lastKey);
  });

  it('omits nextToken when the repository does not report lastEvaluatedKey', async () => {
    const fakes = makeFakes();
    fakes.state.page = { items: [metadataRecord] };

    const page = await listTicketsByStatus(fakes.deps, { status: 'READY' });

    expect('nextToken' in page).toBe(false);
    expect(page.items).toHaveLength(1);
    expect(fakes.listCalls).toEqual([{ status: 'READY', limit: 20 }]);
  });
});

describe('getTicketEvents', () => {
  it('throws NotFoundError without querying events when metadata is missing', async () => {
    const fakes = makeFakes();
    fakes.state.metadata = null;

    const error = await captureError(getTicketEvents(fakes.deps, TICKET_ID));

    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).code).toBe('TICKET_NOT_FOUND');
    expect(fakes.metadataCalls).toEqual([TICKET_ID]);
    expect(fakes.eventsCalls).toEqual([]);
  });

  it('returns the chronological event list when the ticket exists', async () => {
    const fakes = makeFakes();
    fakes.state.events = [
      eventRecord,
      { ...eventRecord, eventId: 'e-2', SK: 'EVENT#2026-12-20T11:00:00.000Z#e-2' },
    ];

    const result = await getTicketEvents(fakes.deps, TICKET_ID);

    expect(result.ticketId).toBe(TICKET_ID);
    expect(fakes.eventsCalls).toEqual([TICKET_ID]);
    expect(result.events.map((event) => event.eventId)).toEqual(['e-1', 'e-2']);
  });
});
