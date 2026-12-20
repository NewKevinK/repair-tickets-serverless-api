import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { TicketsStack } from '../../infra/lib/tickets-stack';

type Resource = {
  Type?: string;
  Properties?: Record<string, unknown>;
  DeletionPolicy?: string;
};

function soleResource(resources: Record<string, Resource>): Resource {
  const values = Object.values(resources);
  expect(values).toHaveLength(1);
  const value = values[0];
  if (value === undefined) {
    throw new Error('expected exactly one resource');
  }
  return value;
}

function soleQueue(
  queues: Record<string, Resource>,
  predicate: (queue: Resource) => boolean,
): Resource {
  const matches = Object.values(queues).filter(predicate);
  expect(matches).toHaveLength(1);
  const match = matches[0];
  if (match === undefined) {
    throw new Error('expected exactly one matching queue');
  }
  return match;
}

describe('TicketsStack — DynamoDB Single-Table + SQS/DLQ', () => {
  let template: Template;

  beforeAll(() => {
    const app = new cdk.App();
    const stack = new TicketsStack(app, 'TestTicketsStack');
    template = Template.fromStack(stack);
  }, 30_000);

  it('creates exactly one PAY_PER_REQUEST table with PK/SK keys, TTL enabled and Delete policy', () => {
    const table = soleResource(template.findResources('AWS::DynamoDB::Table'));

    expect(table.Type).toBe('AWS::DynamoDB::Table');
    expect(table.DeletionPolicy).toBe('Delete');
    expect(table.Properties?.['BillingMode']).toBe('PAY_PER_REQUEST');
    expect(table.Properties?.['KeySchema']).toEqual([
      { AttributeName: 'PK', KeyType: 'HASH' },
      { AttributeName: 'SK', KeyType: 'RANGE' },
    ]);
    expect(table.Properties?.['TimeToLiveSpecification']).toEqual({
      AttributeName: 'ttl',
      Enabled: true,
    });
  });

  it('defines the GSI1 index with GSI1PK/GSI1SK keys and ALL projection', () => {
    const table = soleResource(template.findResources('AWS::DynamoDB::Table'));
    const indexes = table.Properties?.['GlobalSecondaryIndexes'] as Record<string, unknown>[];

    expect(indexes).toHaveLength(1);
    expect(indexes[0]).toMatchObject({
      IndexName: 'GSI1',
      KeySchema: [
        { AttributeName: 'GSI1PK', KeyType: 'HASH' },
        { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
      ],
      Projection: { ProjectionType: 'ALL' },
    });
  });

  it('creates exactly two queues: a 14-day DLQ without RedrivePolicy', () => {
    const queues = template.findResources('AWS::SQS::Queue');
    expect(Object.keys(queues)).toHaveLength(2);

    const dlq = soleQueue(queues, (queue) => !('RedrivePolicy' in (queue.Properties ?? {})));
    expect(String(dlq.Properties?.['MessageRetentionPeriod'])).toBe('1209600');
    expect(dlq.DeletionPolicy).toBe('Delete');
  });

  it('configures the main queue with 180s visibility and maxReceiveCount 3 to the DLQ', () => {
    const queues = template.findResources('AWS::SQS::Queue');

    const mainQueue = soleQueue(queues, (queue) => 'RedrivePolicy' in (queue.Properties ?? {}));
    expect(mainQueue.Properties?.['VisibilityTimeout']).toBe(180);
    expect(mainQueue.Properties?.['MessageRetentionPeriod']).toBe(4 * 86_400);
    expect(mainQueue.DeletionPolicy).toBe('Delete');

    const redrive = mainQueue.Properties?.['RedrivePolicy'] as {
      maxReceiveCount: number;
      deadLetterTargetArn: unknown;
    };
    expect(redrive.maxReceiveCount).toBe(3);
    expect(redrive.deadLetterTargetArn).toBeDefined();
  });
});
