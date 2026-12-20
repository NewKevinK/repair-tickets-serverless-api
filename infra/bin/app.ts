import * as cdk from 'aws-cdk-lib';
import { TicketsStack } from '../lib/tickets-stack';

const app = new cdk.App();

const stack = new TicketsStack(app, 'RepairTicketsStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'us-east-1',
  },
});

cdk.Tags.of(stack).add('Project', 'repair-tickets-serverless-api');
cdk.Tags.of(stack).add('ManagedBy', 'aws-cdk');

app.synth();
