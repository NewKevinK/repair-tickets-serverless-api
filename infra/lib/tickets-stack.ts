import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';

export class TicketsStack extends cdk.Stack {
  public readonly ticketsTable: dynamodb.Table;
  public readonly ticketEventsDlq: sqs.Queue;
  public readonly ticketEventsQueue: sqs.Queue;

  constructor(scope: Construct, id: string, props: cdk.StackProps = {}) {
    super(scope, id, props);

    // En producción la tabla usaría RemovalPolicy.RETAIN + PITR; DESTROY permite
    // `cdk destroy` limpio en Fase 5 sin dejar recursos huérfanos.
    this.ticketsTable = new dynamodb.Table(this, 'TicketsTable', {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.ticketsTable.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    this.ticketEventsDlq = new sqs.Queue(this, 'TicketEventsDLQ', {
      retentionPeriod: cdk.Duration.days(14),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.ticketEventsQueue = new sqs.Queue(this, 'TicketEventsQueue', {
      // 6x el timeout de 30s de notification-worker.
      visibilityTimeout: cdk.Duration.seconds(180),
      retentionPeriod: cdk.Duration.days(4),
      deadLetterQueue: {
        queue: this.ticketEventsDlq,
        maxReceiveCount: 3,
      },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
  }
}
