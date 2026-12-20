import { SendMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import type { TicketDomainEvent } from './types';

export interface TicketEventPublisher {
  publish(event: TicketDomainEvent): Promise<void>;
}

export class SqsEventPublisher implements TicketEventPublisher {
  constructor(
    private readonly sqsClient: SQSClient,
    private readonly queueUrl: string,
  ) {}

  async publish(event: TicketDomainEvent): Promise<void> {
    await this.sqsClient.send(
      new SendMessageCommand({
        QueueUrl: this.queueUrl,
        MessageBody: JSON.stringify(event),
        MessageAttributes: {
          eventType: { DataType: 'String', StringValue: event.eventType },
          correlationId: { DataType: 'String', StringValue: event.correlationId },
        },
      }),
    );
  }
}
