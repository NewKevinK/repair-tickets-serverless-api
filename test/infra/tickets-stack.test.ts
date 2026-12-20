import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { TicketsStack } from '../../infra/lib/tickets-stack';

type Resource = {
  Type?: string;
  Properties?: Record<string, unknown>;
  DeletionPolicy?: string;
};

function soleResource(resources: Record<string, Resource>, expected = 1): Resource {
  const values = Object.values(resources);
  expect(values).toHaveLength(expected);
  const value = values[0];
  if (value === undefined) {
    throw new Error(`expected exactly ${expected} resource(s)`);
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

function resolveRef(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'object' && value !== null) {
    if ('Ref' in value) {
      const ref = (value as { Ref: unknown }).Ref;
      return typeof ref === 'string' ? ref : undefined;
    }
    if ('Fn::GetAtt' in value) {
      const parts = (value as { 'Fn::GetAtt': unknown })['Fn::GetAtt'];
      if (Array.isArray(parts) && typeof parts[0] === 'string') {
        return parts[0];
      }
    }
  }
  return undefined;
}

function getVariables(fn: Resource): Record<string, string> | undefined {
  const environment = fn.Properties?.['Environment'] as
    { Variables?: Record<string, string> } | undefined;
  return environment?.Variables;
}

describe('TicketsStack', () => {
  let template: Template;

  beforeAll(() => {
    const app = new cdk.App();
    const stack = new TicketsStack(app, 'TestTicketsStack');
    template = Template.fromStack(stack);
  }, 60_000);

  describe('DynamoDB Single-Table + SQS/DLQ', () => {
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

  describe('Lambda functions, LogGroups, IAM y event source', () => {
    it('creates exactly 6 functions (no Custom::LogRetention) and 6 LogGroups with 7-day retention and Delete policy', () => {
      const functions = template.findResources('AWS::Lambda::Function');
      expect(Object.keys(functions)).toHaveLength(6);
      expect(Object.keys(template.findResources('Custom::LogRetention'))).toHaveLength(0);

      const logGroups = template.findResources('AWS::Logs::LogGroup');
      expect(Object.keys(logGroups)).toHaveLength(6);
      for (const group of Object.values(logGroups)) {
        expect(group.Properties?.['RetentionInDays']).toBe(7);
        expect(group.DeletionPolicy).toBe('Delete');
      }
    });

    it('runs every function on nodejs26.x/arm64/256MB with TICKETS_TABLE_NAME and only writers with the queue URL', () => {
      const functions = Object.values(template.findResources('AWS::Lambda::Function'));
      expect(functions).toHaveLength(6);

      let withQueueUrl = 0;
      for (const fn of functions) {
        expect(fn.Properties?.['Runtime']).toBe('nodejs26.x');
        expect(fn.Properties?.['Architectures']).toEqual(['arm64']);
        expect(fn.Properties?.['MemorySize']).toBe(256);

        const variables = getVariables(fn);
        expect(variables?.['TICKETS_TABLE_NAME']).toBeDefined();
        if (variables?.['TICKET_EVENTS_QUEUE_URL'] !== undefined) {
          withQueueUrl += 1;
        }
      }

      expect(withQueueUrl).toBe(2);
    });

    it('creates exactly one EventSourceMapping with BatchSize 10 and ReportBatchItemFailures', () => {
      const mappings = template.findResources('AWS::Lambda::EventSourceMapping');
      const mapping = soleResource(mappings);

      expect(mapping.Properties?.['BatchSize']).toBe(10);
      expect(mapping.Properties?.['FunctionResponseTypes']).toEqual(['ReportBatchItemFailures']);
    });

    it('grants read-only DynamoDB (no write actions, no sqs:SendMessage) to the 3 read functions', () => {
      const functions = template.findResources('AWS::Lambda::Function');
      const mapping = soleResource(template.findResources('AWS::Lambda::EventSourceMapping'));
      const workerLogicalId = resolveRef(mapping.Properties?.['FunctionName']);

      const actionsByRole = new Map<string, string[]>();
      for (const policy of Object.values(template.findResources('AWS::IAM::Policy'))) {
        const roles = (policy.Properties?.['Roles'] ?? []) as { Ref: string }[];
        const document = policy.Properties?.['PolicyDocument'] as {
          Statement: { Action?: string | string[] }[];
        };
        const actions = (document.Statement ?? []).flatMap((statement) =>
          Array.isArray(statement.Action) ? statement.Action : [statement.Action ?? ''],
        );
        for (const role of roles) {
          const existing = actionsByRole.get(role.Ref) ?? [];
          actionsByRole.set(role.Ref, [...existing, ...actions]);
        }
      }

      const forbiddenForReaders = [
        'dynamodb:PutItem',
        'dynamodb:UpdateItem',
        'dynamodb:DeleteItem',
        'sqs:SendMessage',
      ];

      let readers = 0;
      let writers = 0;
      let workerChecked = 0;

      for (const [logicalId, fn] of Object.entries(functions)) {
        const roleLogicalId = resolveRef(fn.Properties?.['Role']);
        const actions = actionsByRole.get(roleLogicalId ?? '') ?? [];
        expect(actions.length).toBeGreaterThan(0);

        if (logicalId === workerLogicalId) {
          expect(actions).not.toContain('sqs:SendMessage');
          workerChecked += 1;
          continue;
        }

        const variables = getVariables(fn);
        if (variables?.['TICKET_EVENTS_QUEUE_URL'] !== undefined) {
          expect(actions).toContain('sqs:SendMessage');
          writers += 1;
        } else {
          for (const action of actions) {
            expect(forbiddenForReaders).not.toContain(action);
          }
          expect(actions).toContain('dynamodb:GetItem');
          expect(actions).toContain('dynamodb:Query');
          readers += 1;
        }
      }

      expect(readers).toBe(3);
      expect(writers).toBe(2);
      expect(workerChecked).toBe(1);
    });
  });

  describe('HTTP API v2 y CfnOutputs', () => {
    it('creates exactly one API with ProtocolType HTTP', () => {
      const api = soleResource(template.findResources('AWS::ApiGatewayV2::Api'));

      expect(api.Properties?.['ProtocolType']).toBe('HTTP');
    });

    it('registers exactly the 5 README routes with one AWS_PROXY integration each', () => {
      const routes = template.findResources('AWS::ApiGatewayV2::Route');
      expect(Object.keys(routes)).toHaveLength(5);

      const routeKeys = Object.values(routes)
        .map((route) => route.Properties?.['RouteKey'])
        .sort();
      expect(routeKeys).toEqual([
        'GET /tickets',
        'GET /tickets/{ticketCode}',
        'GET /tickets/{ticketId}/events',
        'PATCH /tickets/{ticketId}/status',
        'POST /tickets',
      ]);

      const integrations = template.findResources('AWS::ApiGatewayV2::Integration');
      expect(Object.keys(integrations)).toHaveLength(5);
      for (const integration of Object.values(integrations)) {
        expect(integration.Properties?.['IntegrationType']).toBe('AWS_PROXY');
        expect(integration.Properties?.['IntegrationUri']).toBeDefined();
      }
    });

    it('publishes the 4 expected CfnOutputs', () => {
      const outputs = template.findOutputs('*');

      expect(Object.keys(outputs).sort()).toEqual([
        'ApiUrl',
        'TicketEventsDlqUrl',
        'TicketEventsQueueUrl',
        'TicketsTableName',
      ]);
    });
  });
});
