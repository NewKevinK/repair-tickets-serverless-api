import * as cdk from 'aws-cdk-lib';
import {
  CorsHttpMethod,
  HttpApi,
  HttpMethod,
  HttpRoute,
  HttpRouteKey,
} from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import * as path from 'node:path';

export class TicketsStack extends cdk.Stack {
  public readonly ticketsTable: dynamodb.Table;
  public readonly ticketEventsDlq: sqs.Queue;
  public readonly ticketEventsQueue: sqs.Queue;
  public readonly createTicketFn: NodejsFunction;
  public readonly getTicketByCodeFn: NodejsFunction;
  public readonly listTicketsByStatusFn: NodejsFunction;
  public readonly updateTicketStatusFn: NodejsFunction;
  public readonly getTicketEventsFn: NodejsFunction;
  public readonly notificationWorkerFn: NodejsFunction;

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

    this.createTicketFn = this.createFunction('createTicketFn', 'create-ticket.ts', {
      timeoutSeconds: 15,
      environment: { TICKET_EVENTS_QUEUE_URL: this.ticketEventsQueue.queueUrl },
    });
    this.getTicketByCodeFn = this.createFunction('getTicketByCodeFn', 'get-ticket-by-code.ts', {
      timeoutSeconds: 15,
    });
    this.listTicketsByStatusFn = this.createFunction(
      'listTicketsByStatusFn',
      'list-tickets-by-status.ts',
      { timeoutSeconds: 15 },
    );
    this.updateTicketStatusFn = this.createFunction(
      'updateTicketStatusFn',
      'update-ticket-status.ts',
      {
        timeoutSeconds: 15,
        environment: { TICKET_EVENTS_QUEUE_URL: this.ticketEventsQueue.queueUrl },
      },
    );
    this.getTicketEventsFn = this.createFunction('getTicketEventsFn', 'get-ticket-events.ts', {
      timeoutSeconds: 15,
    });
    this.notificationWorkerFn = this.createFunction(
      'notificationWorkerFn',
      'notification-worker.ts',
      { timeoutSeconds: 30 },
    );

    // Escritura + publicación de eventos (AP-01/AP-05).
    this.ticketsTable.grantReadWriteData(this.createTicketFn);
    this.ticketEventsQueue.grantSendMessages(this.createTicketFn);

    // grantReadData incluye dynamodb:Scan por defecto en CDK; el código de la
    // app nunca lo usa (cero Scan) y se acotaría con
    // table.grant(fn, 'dynamodb:GetItem', 'dynamodb:Query') cubriendo también
    // el ARN de GSI1 si se exigiera bloqueo a nivel IAM.
    this.ticketsTable.grantReadData(this.getTicketByCodeFn);
    this.ticketsTable.grantReadData(this.listTicketsByStatusFn);
    this.ticketsTable.grantReadData(this.getTicketEventsFn);

    this.ticketsTable.grantReadWriteData(this.updateTicketStatusFn);
    this.ticketEventsQueue.grantSendMessages(this.updateTicketStatusFn);

    this.ticketsTable.grantReadWriteData(this.notificationWorkerFn);
    this.notificationWorkerFn.addEventSource(
      new SqsEventSource(this.ticketEventsQueue, {
        batchSize: 10,
        reportBatchItemFailures: true,
      }),
    );

    const httpApi = new HttpApi(this, 'TicketsHttpApi', {
      description: 'HTTP API v2 para el microservicio de tickets de reparación',
      // En producción se restringe allowOrigins al dominio del frontend.
      corsPreflight: {
        allowMethods: [
          CorsHttpMethod.GET,
          CorsHttpMethod.POST,
          CorsHttpMethod.PATCH,
          CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: ['content-type', 'x-correlation-id'],
        allowOrigins: ['*'],
      },
    });

    new HttpRoute(this, 'CreateTicketRoute', {
      httpApi,
      routeKey: HttpRouteKey.with('/tickets', HttpMethod.POST),
      integration: new HttpLambdaIntegration('CreateTicketIntegration', this.createTicketFn),
    });
    new HttpRoute(this, 'GetTicketByCodeRoute', {
      httpApi,
      routeKey: HttpRouteKey.with('/tickets/{ticketCode}', HttpMethod.GET),
      integration: new HttpLambdaIntegration('GetTicketByCodeIntegration', this.getTicketByCodeFn),
    });
    new HttpRoute(this, 'ListTicketsByStatusRoute', {
      httpApi,
      routeKey: HttpRouteKey.with('/tickets', HttpMethod.GET),
      integration: new HttpLambdaIntegration(
        'ListTicketsByStatusIntegration',
        this.listTicketsByStatusFn,
      ),
    });
    new HttpRoute(this, 'UpdateTicketStatusRoute', {
      httpApi,
      routeKey: HttpRouteKey.with('/tickets/{ticketId}/status', HttpMethod.PATCH),
      integration: new HttpLambdaIntegration(
        'UpdateTicketStatusIntegration',
        this.updateTicketStatusFn,
      ),
    });
    new HttpRoute(this, 'GetTicketEventsRoute', {
      httpApi,
      routeKey: HttpRouteKey.with('/tickets/{ticketId}/events', HttpMethod.GET),
      integration: new HttpLambdaIntegration('GetTicketEventsIntegration', this.getTicketEventsFn),
    });

    new cdk.CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint });
    new cdk.CfnOutput(this, 'TicketsTableName', { value: this.ticketsTable.tableName });
    new cdk.CfnOutput(this, 'TicketEventsQueueUrl', { value: this.ticketEventsQueue.queueUrl });
    new cdk.CfnOutput(this, 'TicketEventsDlqUrl', { value: this.ticketEventsDlq.queueUrl });
  }

  private createFunction(
    id: string,
    entryFilename: string,
    options: { timeoutSeconds: number; environment?: Record<string, string> },
  ): NodejsFunction {
    // LogGroup explícito en vez del logRetention deprecado (evita el custom
    // resource Custom::LogRetention con una Lambda extra).
    const logGroup = new logs.LogGroup(this, `${id}LogGroup`, {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    return new NodejsFunction(this, id, {
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(options.timeoutSeconds),
      handler: 'handler',
      entry: path.join(__dirname, '../../src/handlers', entryFilename),
      logGroup,
      environment: {
        TICKETS_TABLE_NAME: this.ticketsTable.tableName,
        ...options.environment,
      },
      bundling: { minify: true, sourceMap: true },
    });
  }
}
