import { mockClient } from 'aws-sdk-client-mock';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { sqsClient } from '../../src/lib/aws-clients';
import { SqsEventPublisher } from '../../src/repositories/event-publisher';
import type { TicketCreatedEvent, TicketStatusChangedEvent } from '../../src/repositories/types';

const sqsMock = mockClient(SQSClient);
const QUEUE_URL = 'https://sqs.us-east-1.amazonaws.com/1234567890123/ticket-events';
const publisher = new SqsEventPublisher(sqsClient, QUEUE_URL);

const createdEvent: TicketCreatedEvent = {
  eventId: 'e-1',
  eventType: 'TicketCreated',
  ticketId: 't-1',
  ticketCode: 'UF-8K2P',
  deviceModel: 'iPhone 15',
  status: 'RECEIVED',
  occurredAt: '2026-12-20T10:00:00.000Z',
  correlationId: 'corr-1',
};

const statusChangedEvent: TicketStatusChangedEvent = {
  eventId: 'e-2',
  eventType: 'TicketStatusChanged',
  ticketId: 't-1',
  ticketCode: 'UF-8K2P',
  fromStatus: 'RECEIVED',
  toStatus: 'IN_DIAGNOSIS',
  note: 'Diagnóstico iniciado',
  occurredAt: '2026-12-20T11:00:00.000Z',
  correlationId: 'corr-2',
};

beforeEach(() => {
  sqsMock.reset();
});

afterAll(() => {
  sqsMock.restore();
});

describe('SqsEventPublisher', () => {
  it('sends a SendMessageCommand with the exact queue URL and a JSON body identical to the event', async () => {
    sqsMock.on(SendMessageCommand).resolves({ MessageId: 'msg-1' });

    await publisher.publish(createdEvent);

    const input = sqsMock.commandCalls(SendMessageCommand)[0]?.args[0].input;
    expect(input?.QueueUrl).toBe(QUEUE_URL);
    expect(input?.MessageBody).toBeDefined();
    expect(JSON.parse(input?.MessageBody ?? '{}')).toEqual(createdEvent);
  });

  it('includes eventType and correlationId message attributes with DataType String', async () => {
    sqsMock.on(SendMessageCommand).resolves({ MessageId: 'msg-2' });

    await publisher.publish(statusChangedEvent);

    const input = sqsMock.commandCalls(SendMessageCommand)[0]?.args[0].input;
    expect(input?.MessageAttributes).toEqual({
      eventType: { DataType: 'String', StringValue: 'TicketStatusChanged' },
      correlationId: { DataType: 'String', StringValue: 'corr-2' },
    });
  });

  it('publishes both TicketCreated and TicketStatusChanged events', async () => {
    sqsMock.on(SendMessageCommand).resolves({ MessageId: 'msg-3' });

    await publisher.publish(createdEvent);
    await publisher.publish(statusChangedEvent);

    const calls = sqsMock.commandCalls(SendMessageCommand);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[0]?.args[0].input?.MessageBody ?? '{}')).toEqual(createdEvent);
    expect(JSON.parse(calls[1]?.args[0].input?.MessageBody ?? '{}')).toEqual(statusChangedEvent);
    expect(calls[0]?.args[0].input?.MessageAttributes?.['eventType']?.StringValue).toBe(
      'TicketCreated',
    );
  });

  it('propagates the error when the SQS client rejects', async () => {
    sqsMock.on(SendMessageCommand).rejects(new Error('sqs unreachable'));

    await expect(publisher.publish(createdEvent)).rejects.toThrow('sqs unreachable');
  });
});
